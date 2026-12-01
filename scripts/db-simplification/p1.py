#!/usr/bin/env python3
"""P0/P1 SQLite preparation and isolated conversion. The source is never written."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
BASELINES = {"local-v1": "source-v1.json", "production-v1": "source-production-v1.json"}
SCHEMA = json.loads((HERE / BASELINES["local-v1"]).read_text(encoding="utf-8"))
RETIRED = {name for name, spec in SCHEMA["tables"].items() if spec["p1"] == "archive"}
MIGRATION = "20261201100000_p1_retire_legacy_models"
PERMISSIONS = {
    "annualGoal.viewDepartmentPlans": "VIEW_ANNUAL_GOAL_DEPARTMENT_PLANS",
    "annualGoal.editDepartmentPlans": "EDIT_ANNUAL_GOAL_DEPARTMENT_PLANS",
    "annualGoal.viewTeamPlans": "VIEW_ANNUAL_GOAL_TEAM_PLANS",
    "annualGoal.editTeamPlans": "EDIT_ANNUAL_GOAL_TEAM_PLANS",
    "annualGoal.updateProgress": "UPDATE_ANNUAL_GOAL_PROGRESS",
}


def load_baseline(name):
    schema = json.loads((HERE / BASELINES[name]).read_text(encoding="utf-8"))
    if name != "local-v1":
        if schema.pop("extends", None) != "local-v1":
            raise ValueError("Production baseline must extend the reviewed local baseline")
        overrides = schema.pop("tableOverrides")
        if set(overrides) - set(SCHEMA["tables"]):
            raise ValueError("Production baseline cannot introduce unreviewed tables")
        schema = {**SCHEMA, **schema, "tables": {**SCHEMA["tables"], **overrides}}
    if {t for t, s in schema["tables"].items() if s["p1"] == "archive"} != RETIRED:
        raise ValueError("Baseline must preserve the reviewed P1 retirement scope")
    return schema


def quote(name):
    return '"' + name.replace('"', '""') + '"'


def canonical(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def digest(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def file_hash(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def historical_migration_bytes(path, expected):
    raw = Path(path).read_bytes()
    for candidate in (raw, raw.replace(b"\r\n", b"\n")):
        if hashlib.sha256(candidate).hexdigest() == expected:
            return candidate
    raise ValueError("Local historical migration changed: " + str(path))


def historical_checksum_matches(name, stored, expected):
    if stored == expected:
        return True
    if expected is None:
        return False
    try:
        baseline = historical_migration_bytes(ROOT / "db/prisma/migrations" / name / "migration.sql", expected)
    except (OSError, ValueError):
        return False
    # Only line-ending equivalents of the independently verified baseline qualify.
    lf = baseline.replace(b"\r\n", b"\n")
    return stored in {hashlib.sha256(v).hexdigest() for v in (lf, lf.replace(b"\n", b"\r\n"))}


def sql_tokens(sql):
    # Prisma changes whitespace around punctuation; retain quoted literal content.
    return re.findall(r"'(?:''|[^'])*'|\"(?:\"\"|[^\"])*\"|`[^`]*`|\[[^\]]*\]|\w+|[^\s]", sql)


def artifacts(path):
    path = Path(path).resolve()
    if path.is_relative_to(ROOT) and not path.is_relative_to(ROOT / "db/backups"):
        raise ValueError("Sensitive artifacts inside the repository must be under ignored db/backups/")
    return path


def write_json(path, value):
    path = artifacts(path)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
        stream.write(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n")


def readonly(path):
    conn = sqlite3.connect(Path(path).resolve(strict=True).as_uri() + "?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA query_only=ON")
    return conn


def tables(conn):
    return {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")} - {"_prisma_migrations"}


def rows(conn, table):
    return [dict(r) for r in conn.execute("SELECT * FROM " + quote(table))]


def ordered(values):
    return sorted(values, key=canonical)


def column_shape(conn, table):
    return sorted([list(r)[1:] for r in conn.execute("PRAGMA table_info(" + quote(table) + ")")], key=lambda r: r[0])


def table_sql(conn, table):
    return conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()[0]


def index_shape(conn, table):
    return sorted(sql_tokens(r[0]) for r in conn.execute("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL", (table,)))


def structure_difference(conn, table, spec):
    expected_columns = {c[0]: c[1:] for c in spec["columns"]}
    actual_columns = {c[0]: c[1:] for c in column_shape(conn, table)}
    actual_sql = table_sql(conn, table)
    actual_indexes = index_shape(conn, table)
    expected_indexes = sorted(map(sql_tokens, spec["indexes"]))
    details = {}
    if actual_columns != expected_columns:
        details["columns"] = {
            "missing": sorted(expected_columns.keys() - actual_columns.keys()),
            "extra": sorted(actual_columns.keys() - expected_columns.keys()),
            "changed": {name: {"expected": expected_columns[name], "actual": actual_columns[name]}
                        for name in sorted(expected_columns.keys() & actual_columns.keys())
                        if expected_columns[name] != actual_columns[name]},
        }
    if sql_tokens(actual_sql) != sql_tokens(spec["sql"]):
        details["tableSql"] = {"expected": spec["sql"], "actual": actual_sql}
    if actual_indexes != expected_indexes:
        details["indexes"] = {
            "missing": [i for i in expected_indexes if i not in actual_indexes],
            "extra": [i for i in actual_indexes if i not in expected_indexes],
        }
    return details


def data_fingerprint(conn):
    return digest({t: ordered(rows(conn, t)) for t in sorted(tables(conn) | {"_prisma_migrations"})})


def snapshot(source, target):
    target = artifacts(target)
    if target == Path(source).resolve() or target.exists():
        raise ValueError("Snapshot target must be a new file different from source")
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    os.close(fd)
    src, dst = readonly(source), sqlite3.connect(target)
    try:
        src.backup(dst)  # Includes committed WAL pages, unlike copying the main file.
        dst.execute("PRAGMA journal_mode=DELETE")
    finally:
        src.close()
        dst.close()
    return file_hash(target)


def permission_review(conn):
    definitions = {r["id"]: r for r in rows(conn, "AnnualGoalPermission")}
    grants = [r for r in rows(conn, "OrgPermissionGrant") if r["moduleKey"] == "ANNUAL_GOAL"]
    comparisons = []
    for old in rows(conn, "RoleAnnualGoalPermission"):
        code = definitions.get(old["annualGoalPermissionId"], {}).get("code")
        anchor = old["departmentOrgNodeId"] if old["scopeType"] == "DEPARTMENT" else None
        direct = [g for g in grants if g["subjectType"] == "ROLE" and g["roleType"] == old["roleType"] and
                  g["abilityKey"] == PERMISSIONS.get(code) and g["orgNodeId"] == anchor and g["isActive"]]
        comparisons.append({"sourceId": old["id"], "legacyCode": code, "ability": PERMISSIONS.get(code),
                            "scope": old["scopeType"], "orgNodeId": anchor, "role": old["roleType"],
                            "legacyAllowed": bool(old["allowed"]), "currentDirectScopes": sorted({g["scopeType"] for g in direct})})
    return {"policy": "Preserve current OrgPermissionGrant without rewriting old settings. Direct-anchor differences do not measure effective access; compare runtime resolver results separately.",
            "currentGrantCount": len(grants), "comparisons": comparisons}


def preflight(conn, baseline=None):
    schema = baseline if baseline is not None else SCHEMA
    errors, names = [], tables(conn)
    expected = set(schema["tables"])
    if names != expected:
        errors.append({"kind": "unsupported_tables", "missing": sorted(expected - names), "extra": sorted(names - expected)})
    objects = [dict(r) for r in conn.execute("SELECT type,name FROM sqlite_master WHERE type IN ('trigger','view') ORDER BY type,name")]
    if objects:
        errors.append({"kind": "unsupported_views_or_triggers", "objects": objects})
    for table in sorted(names & expected):
        spec = schema["tables"][table]
        details = structure_difference(conn, table, spec)
        if details:
            errors.append({"kind": "unsupported_structure", "table": table, "details": details})
    integrity = [r[0] for r in conn.execute("PRAGMA integrity_check")]
    if integrity != ["ok"]:
        errors.append({"kind": "integrity_check", "details": integrity})
    foreign_keys = [dict(zip(["table", "rowid", "parent", "fkIndex"], r)) for r in conn.execute("PRAGMA foreign_key_check")]
    if foreign_keys:
        errors.append({"kind": "foreign_keys", "details": foreign_keys})
    exists = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='_prisma_migrations'").fetchone()
    if not exists:
        errors.append({"kind": "missing_migration_history"})
    else:
        history = rows(conn, "_prisma_migrations")
        applied = {r["migration_name"]: r for r in history if r["finished_at"] and not r["rolled_back_at"]}
        if any(not r["finished_at"] and not r["rolled_back_at"] for r in history):
            errors.append({"kind": "unfinished_migration"})
        if set(applied) != set(schema["migrations"]):
            errors.append({"kind": "unsupported_migration_history",
                           "missing": sorted(set(schema["migrations"]) - set(applied)),
                           "extra": sorted(set(applied) - set(schema["migrations"]))})
        changed = sorted(n for n, r in applied.items()
                         if not historical_checksum_matches(n, r["checksum"], schema["migrations"].get(n)))
        if changed:
            errors.append({"kind": "migration_checksum_mismatch", "migrations": changed})
    report = {"formatVersion": 1, "sourceVersion": schema["version"], "targetVersion": schema["target"],
              "tables": {t: {"count": conn.execute("SELECT count(*) FROM " + quote(t)).fetchone()[0],
                             "p1": schema["tables"].get(t, {}).get("p1", "unknown"),
                             "later": schema["tables"].get(t, {}).get("later", "unknown")} for t in sorted(names)}, "errors": errors}
    compatible = names == expected and not any(e["kind"] == "unsupported_structure" for e in errors)
    if compatible:
        refs = conn.execute("SELECT count(*) FROM BusinessAssessmentCycle WHERE ruleId IS NOT NULL").fetchone()[0]
        if refs:
            errors.append({"kind": "legacy_assessment_reference_requires_mapping", "count": refs})
        for cycle in rows(conn, "BusinessAssessmentCycle"):
            try:
                config = json.loads(cycle["passingStandardsJson"])
                if not isinstance(config, list):
                    raise ValueError("not an array")
                for item in config:
                    if (not isinstance(item, dict) or not item.get("scopeId") or item.get("scopeType") not in ("USER", "ORG_NODE") or
                            item.get("scoringType") not in ("NUMERIC", "GRADE")):
                        raise ValueError("invalid passing standard")
            except (ValueError, TypeError):
                errors.append({"kind": "invalid_cycle_snapshot", "cycleHash": digest(cycle["id"])})
        unknown_codes = sum(r["code"] not in PERMISSIONS for r in rows(conn, "AnnualGoalPermission"))
        if unknown_codes:
            errors.append({"kind": "unknown_legacy_permission", "count": unknown_codes})
        references = [
            ("RoleAnnualGoalPermission", "annualGoalPermissionId", "AnnualGoalPermission"),
            ("RoleAnnualGoalPermission", "departmentOrgNodeId", "OrgNode"),
            ("BusinessAssessmentRuleSubject", "ruleId", "BusinessAssessmentRule"),
            ("BusinessAssessmentPassingStandard", "ruleSubjectId", "BusinessAssessmentRuleSubject"),
            ("BusinessAssessmentSubject", "cycleId", "BusinessAssessmentCycle"),
            ("BusinessAssessmentResult", "cycleId", "BusinessAssessmentCycle"),
            ("BusinessAssessmentResult", "subjectId", "BusinessAssessmentSubject"),
            ("BusinessAssessmentSummary", "cycleId", "BusinessAssessmentCycle"),
        ]
        required_references = {(r["table"], r["field"], r["parent"]) for r in schema.get("logicalReferences", [])}
        references += sorted(required_references)
        for table, field, parent in references:
            empty_filter = "" if (table, field, parent) in required_references else " AND s." + quote(field) + "!=''"
            count = conn.execute("SELECT count(*) FROM " + quote(table) + " s LEFT JOIN " + quote(parent) + " p ON s." + quote(field) + "=p.id WHERE s." + quote(field) + " IS NOT NULL" + empty_filter + " AND p.id IS NULL").fetchone()[0]
            if count:
                errors.append({"kind": "business_reference", "table": table, "field": field, "parent": parent, "count": count})
        report["permissionReview"] = permission_review(conn)
        if exists:
            report["sourceDataSha256"] = data_fingerprint(conn)
    report["ready"] = not errors
    return report


def reviewed(report, review_path):
    if not review_path:
        return report
    review = json.loads(Path(review_path).read_text(encoding="utf-8"))
    if not report.get("sourceDataSha256") or review.get("sourceDataSha256") != report["sourceDataSha256"]:
        raise ValueError("Review does not match this source dataset; review the new snapshot separately")
    accepted = review.get("acceptedFindings", [])
    for item in accepted:
        finding = item.get("finding", {})
        allowed = finding.get("kind") == "migration_checksum_mismatch" or (
            finding.get("kind") == "foreign_keys" and bool(finding.get("details")) and
            all(f["table"] == "PersonalKpi" and f["parent"] == "User" for f in finding["details"]))
        if not allowed or not item.get("reason") or finding not in report["errors"]:
            raise ValueError("Only exact existing untouched KPI/User or checksum findings may be reviewed")
    report["reviewedExistingFindings"] = accepted
    report["errors"] = [e for e in report["errors"] if e not in [a["finding"] for a in accepted]]
    report["ready"] = not report["errors"]
    return report


def archive(conn, baseline=None):
    schema = baseline if baseline is not None else SCHEMA
    return {"formatVersion": 1, "sourceVersion": schema["version"], "sourceDataSha256": data_fingerprint(conn),
            "tables": {t: {"sql": table_sql(conn, t), "columns": column_shape(conn, t), "rows": ordered(rows(conn, t))} for t in sorted(RETIRED)},
            "cycleLegacyReferences": ordered([{"id": r["id"], "ruleId": r["ruleId"]} for r in rows(conn, "BusinessAssessmentCycle")])}


def prepare(source, run_dir, review=None, baseline=None):
    run = artifacts(run_dir)
    run.mkdir(mode=0o700, parents=True, exist_ok=False)
    frozen = run / "source.db"
    sha = snapshot(source, frozen)
    conn = readonly(frozen)
    try:
        report = reviewed(preflight(conn, baseline), review)
        report["snapshotSha256"] = sha
        write_json(run / "preflight.json", report)
        if not report["ready"]:
            raise ValueError("Preflight blocked; source unchanged, see restricted preflight.json")
        write_json(run / "archive.json", archive(conn, baseline))
        write_json(run / "archive-manifest.json", {"archiveSha256": file_hash(run / "archive.json"), "sourceDataSha256": report["sourceDataSha256"],
                                                  "retiredCounts": {t: report["tables"][t]["count"] for t in sorted(RETIRED)}})
    finally:
        conn.close()
        frozen.chmod(0o400)
    return run


def validate(source, target, archived, baseline=None):
    schema = baseline if baseline is not None else SCHEMA
    errors, expected = [], set(schema["tables"]) - RETIRED
    if canonical(archived) != canonical(archive(source, schema)):
        errors.append({"kind": "archive_mismatch"})
    if tables(target) != expected:
        errors.append({"kind": "target_tables"})
    for table in sorted(expected & tables(target)):
        before, spec = rows(source, table), schema["tables"][table]
        expected_cols = spec["columns"]
        if table == "BusinessAssessmentCycle":
            before = [{k: v for k, v in r.items() if k != "ruleId"} for r in before]
            expected_cols = [c for c in expected_cols if c[0] != "ruleId"]
        if ordered(before) != ordered(rows(target, table)):
            errors.append({"kind": "row_mismatch", "table": table})
        if column_shape(target, table) != sorted(expected_cols, key=lambda r: r[0]):
            errors.append({"kind": "target_columns", "table": table})
        if index_shape(target, table) != sorted(map(sql_tokens, spec["indexes"])):
            errors.append({"kind": "target_indexes", "table": table})
        if table != "BusinessAssessmentCycle" and sql_tokens(table_sql(target, table)) != sql_tokens(spec["sql"]):
            errors.append({"kind": "target_constraints", "table": table})
        if [list(r) for r in source.execute("PRAGMA foreign_key_list(" + quote(table) + ")")] != [list(r) for r in target.execute("PRAGMA foreign_key_list(" + quote(table) + ")")]:
            errors.append({"kind": "target_foreign_key_definition", "table": table})
    source_fk = ordered([list(r) for r in source.execute("PRAGMA foreign_key_check")])
    if source_fk != ordered([list(r) for r in target.execute("PRAGMA foreign_key_check")]):
        errors.append({"kind": "foreign_key_findings_changed"})
    if [r[0] for r in target.execute("PRAGMA integrity_check")] != ["ok"]:
        errors.append({"kind": "target_integrity"})
    target_history = rows(target, "_prisma_migrations")
    if ordered([r for r in target_history if r["migration_name"] != MIGRATION]) != ordered(rows(source, "_prisma_migrations")):
        errors.append({"kind": "original_migration_history_changed"})
    added = [r for r in target_history if r["migration_name"] == MIGRATION]
    if len(added) != 1 or not added[0]["finished_at"] or added[0]["checksum"] != file_hash(HERE / "p1-migrations" / MIGRATION / "migration.sql"):
        errors.append({"kind": "missing_p1_migration"})
    return {"formatVersion": 1, "ready": not errors, "sourceVersion": schema["version"], "targetVersion": schema["target"], "businessTables": len(tables(target)),
            "preservedSchemaDifferences": schema.get("provenance", {}).get("retainedSchemaDifferences", {}),
            "preservedExistingForeignKeyFindings": len(source_fk), "archiveCounts": {t: len(archived["tables"][t]["rows"]) for t in sorted(RETIRED)}, "errors": errors}


def import_database(source, target, run_dir, review=None, baseline=None):
    schema = baseline if baseline is not None else SCHEMA
    target = artifacts(target)
    if target == Path(source).resolve() or target.exists():
        raise ValueError("Target must be a new file; source or existing databases are never overwritten")
    run = prepare(source, run_dir, review, schema)
    # Recheck the persisted archive before any contraction is attempted.
    receipt = json.loads((run / "archive-manifest.json").read_text(encoding="utf-8"))
    if file_hash(run / "archive.json") != receipt["archiveSha256"]:
        raise ValueError("Archive checksum mismatch")
    snapshot(run / "source.db", target)
    history = run / "migrations"
    history.mkdir()
    for name, checksum in schema["migrations"].items():
        path = ROOT / "db/prisma/migrations" / name / "migration.sql"
        content = historical_migration_bytes(path, checksum)
        (history / name).mkdir()
        (history / name / "migration.sql").write_bytes(content)
    shutil.copytree(HERE / "p1-migrations" / MIGRATION, history / MIGRATION)
    (history / "migration_lock.toml").write_text('provider = "sqlite"\n')
    config = run / "prisma.config.ts"
    config.write_text('const config = {schema: ' + json.dumps(str(ROOT / "db/prisma/schema.prisma")) + ', migrations: {path: ' +
                      json.dumps(str(history)) + '}, datasource: {url: ' + json.dumps("file:" + str(target)) + '}};\nexport default config;\n')
    env = {**os.environ, "DATABASE_URL": "file:" + str(target), "NOTIFICATION_SCHEDULER_ENABLED": "false"}
    with (run / "migrate.log").open("w") as log:
        result = subprocess.run(["pnpm", "exec", "prisma", "migrate", "deploy", "--config", str(config)], cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
    if result.returncode:
        raise ValueError("Migration failed; preserve target and run directory for diagnosis")
    src, dst = readonly(run / "source.db"), readonly(target)
    try:
        report = validate(src, dst, json.loads((run / "archive.json").read_text(encoding="utf-8")), schema)
        write_json(run / "validation.json", report)
        if not report["ready"]:
            raise ValueError("Validation failed: " + canonical(report["errors"]))
        return report
    finally:
        src.close()
        dst.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["snapshot", "preflight", "prepare", "import", "validate"])
    parser.add_argument("--source", required=True)
    parser.add_argument("--target")
    parser.add_argument("--output", required=True, help="New report file, or new run directory for prepare/import")
    parser.add_argument("--archive")
    parser.add_argument("--review", help="Exact snapshot-bound review of existing untouched defects; not a blanket bypass")
    parser.add_argument("--baseline", choices=BASELINES, default="local-v1", help="Explicit reviewed source schema; default remains local-v1")
    args = parser.parse_args()
    try:
        baseline = load_baseline(args.baseline)
        if args.command == "snapshot":
            if not args.target:
                raise ValueError("--target required")
            sha = snapshot(args.source, args.target)
            write_json(args.output, {"snapshotSha256": sha})
            Path(args.target).chmod(0o400)
            report = {"ready": True}
        elif args.command == "prepare":
            run = prepare(args.source, args.output, args.review, baseline)
            report = {"ready": True, "prepared": str(run), "sourceUnchanged": True}
        elif args.command == "import":
            if not args.target:
                raise ValueError("--target required")
            report = import_database(args.source, args.target, args.output, args.review, baseline)
        else:
            src = readonly(args.source)
            try:
                src.execute("BEGIN")
                if args.command == "preflight":
                    report = reviewed(preflight(src, baseline), args.review)
                else:
                    if not args.target or not args.archive:
                        raise ValueError("--target and --archive required")
                    dst = readonly(args.target)
                    try:
                        dst.execute("BEGIN")
                        report = validate(src, dst, json.loads(Path(args.archive).read_text(encoding="utf-8")), baseline)
                    finally:
                        dst.close()
                write_json(args.output, report)
            finally:
                src.close()
        print(canonical({k: report[k] for k in ["ready", "businessTables", "preservedExistingForeignKeyFindings", "prepared"] if k in report} |
                        {"errorKinds": [e["kind"] for e in report.get("errors", [])]}))
        return 0 if report["ready"] else 1
    except (ValueError, OSError, sqlite3.Error) as error:
        print(str(error), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
