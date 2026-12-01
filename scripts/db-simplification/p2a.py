#!/usr/bin/env python3
"""P2a isolated expansion/backfill and later contraction, preserving P1 state."""
import argparse
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import os
import sys
import math
from datetime import datetime
import p1

ROOT, HERE = p1.ROOT, p1.HERE
EXPAND = "20261201120000_p2a_embed_review_template_config"
CONTRACT = "20261201123000_p2a_retire_review_config_tables"
META = json.loads((HERE / "p2a-source-v1.json").read_text())
OWNER = "TalentReviewTemplateVersion"
CONFIGS = {"TalentRatingOption": "ratingOptionsConfig", "TalentGradeThreshold": "gradeThresholdsConfig", "TalentNineBoxRule": "nineBoxRulesConfig"}
NEW_COLUMNS = [[name, "JSONB", 1, "'[]'", 0] for name in CONFIGS.values()] + [["configFormatVersion", "INTEGER", 1, "1", 0], ["configRevision", "INTEGER", 1, "0", 0]]


def expanded_shape(columns, sql):
    additions = [p1.quote(name) + " JSONB NOT NULL DEFAULT '[]'" for name in CONFIGS.values()] + [
        '"configFormatVersion" INTEGER NOT NULL DEFAULT 1', '"configRevision" INTEGER NOT NULL DEFAULT 0']
    return columns + NEW_COLUMNS, sql.rstrip().removesuffix(")") + ", " + ", ".join(additions) + ")"


def legacy_config(conn, table, template_id):
    return [{k: row[k] for k in row.keys() if k != "templateVersionId"} for row in conn.execute(
        "SELECT * FROM " + p1.quote(table) + " WHERE templateVersionId=? ORDER BY sortOrder,rowid", (template_id,))]


def embedded(template, field):
    value = json.loads(template[field])
    if not isinstance(value, list) or any(not isinstance(item, dict) for item in value):
        raise ValueError("Configuration must contain objects in an array")
    if len({item.get("id") for item in value}) != len(value):
        raise ValueError("Duplicate embedded IDs")
    table = next(table for table, name in CONFIGS.items() if name == field)
    for item in value:
        for key, kind, _required, _default, _pk in p1.SCHEMA["tables"][table]["columns"]:
            if key == "templateVersionId": continue
            current = item.get(key)
            if key in ("createdAt", "updatedAt"):
                if isinstance(current, str): datetime.fromisoformat(current.replace("Z", "+00:00"))
                elif not isinstance(current, (int, float)) or isinstance(current, bool) or not math.isfinite(current):
                    raise ValueError("Invalid configuration timestamp")
            elif kind in ("REAL", "INTEGER"):
                if not isinstance(current, (int, float)) or isinstance(current, bool) or not math.isfinite(current):
                    raise ValueError("Invalid configuration number")
            elif not isinstance(current, str) or not current.strip():
                raise ValueError("Missing configuration text")
    return value


def base_tables(conn):
    return set(p1.SCHEMA["tables"]) if "AnnualGoalPermission" in p1.tables(conn) else set(p1.SCHEMA["tables"]) - p1.RETIRED


def preflight(conn):
    names, expected, errors = p1.tables(conn), base_tables(conn), []
    if names != expected:
        errors.append({"kind": "unsupported_tables", "missing": sorted(expected - names), "extra": sorted(names - expected)})
    expanded = any(col[0] == "configRevision" for col in p1.column_shape(conn, OWNER))
    for table in sorted(names & expected):
        spec = p1.SCHEMA["tables"][table]
        columns, sql, indexes = spec["columns"], spec["sql"], spec["indexes"]
        if table == "BusinessAssessmentCycle" and "AnnualGoalPermission" not in names:
            columns, sql, indexes = META["cycleColumns"], META["cycleSql"], META["cycleIndexes"]
        if table == OWNER and expanded:
            columns, sql = expanded_shape(columns, sql)
        if (p1.column_shape(conn, table) != sorted(columns, key=lambda r: r[0]) or
                p1.sql_tokens(p1.table_sql(conn, table)) != p1.sql_tokens(sql) or
                p1.index_shape(conn, table) != sorted(map(p1.sql_tokens, indexes))):
            errors.append({"kind": "unsupported_structure", "table": table})
    if list(conn.execute("SELECT 1 FROM sqlite_master WHERE type IN ('view','trigger')")):
        errors.append({"kind": "unsupported_views_or_triggers"})
    if [r[0] for r in conn.execute("PRAGMA integrity_check")] != ["ok"]:
        errors.append({"kind": "integrity_check"})
    fk = [dict(zip(["table", "rowid", "parent", "fkIndex"], r)) for r in conn.execute("PRAGMA foreign_key_check")]
    if fk:
        errors.append({"kind": "foreign_keys", "details": fk})
    history = p1.rows(conn, "_prisma_migrations")
    applied = {r["migration_name"]: r for r in history if r["finished_at"] and not r["rolled_back_at"]}
    checksums = dict(p1.SCHEMA["migrations"])
    if "AnnualGoalPermission" not in names:
        checksums[p1.MIGRATION] = META["p1MigrationSha256"]
    if expanded:
        checksums[EXPAND] = p1.file_hash(ROOT / "db/prisma/migrations" / EXPAND / "migration.sql")
    if set(applied) != set(checksums) or any(not r["finished_at"] and not r["rolled_back_at"] for r in history):
        errors.append({"kind": "unsupported_migration_history"})
    changed = sorted(name for name, row in applied.items() if checksums.get(name) != row["checksum"])
    if changed:
        errors.append({"kind": "migration_checksum_mismatch", "migrations": changed})
    if not any(e["kind"] in ("unsupported_structure", "unsupported_tables") for e in errors):
        for table, field in CONFIGS.items():
            orphan = conn.execute("SELECT count(*) FROM " + p1.quote(table) + " c LEFT JOIN " + OWNER + " t ON t.id=c.templateVersionId WHERE t.id IS NULL").fetchone()[0]
            if orphan:
                errors.append({"kind": "configuration_orphan", "table": table, "count": orphan})
            if expanded:
                for template in p1.rows(conn, OWNER):
                    try:
                        items = embedded(template, field)
                        if template["configFormatVersion"] != 1 or not isinstance(template["configRevision"], int) or template["configRevision"] < 0:
                            raise ValueError("Invalid configuration version")
                        # Compatibility writes synchronize both representations.
                        # Never overwrite newer JSON by re-importing stale rows.
                        if items != legacy_config(conn, table, template["id"]):
                            errors.append({"kind": "configuration_drift", "templateHash": p1.digest(template["id"]), "table": table})
                    except (ValueError, TypeError):
                        errors.append({"kind": "invalid_embedded_configuration", "templateHash": p1.digest(template["id"]), "table": table})
    return {"formatVersion": 1, "sourceVersion": "p1-87" if len(expected) == 87 else "p1-compat-92",
            "expanded": expanded, "sourceDataSha256": p1.data_fingerprint(conn),
            "businessTables": len(names), "errors": errors, "ready": not errors}


def archive(conn):
    return {"formatVersion": 1, "sourceDataSha256": p1.data_fingerprint(conn),
            "tables": {table: {"sql": p1.table_sql(conn, table), "rows": p1.ordered(p1.rows(conn, table))} for table in CONFIGS},
            "sourceTemplates": p1.ordered(p1.rows(conn, OWNER))}


def validate(source, target, archived, contraction):
    errors = []
    if p1.canonical(archive(source)) != p1.canonical(archived):
        errors.append({"kind": "archive_mismatch"})
    expected = p1.tables(source) - (set(CONFIGS) if contraction else set())
    if p1.tables(target) != expected:
        errors.append({"kind": "target_tables"})
    if list(target.execute("SELECT 1 FROM sqlite_master WHERE type IN ('view','trigger')")):
        errors.append({"kind": "target_views_or_triggers"})
    for table in sorted(expected & p1.tables(target)):
        columns, sql = p1.column_shape(source, table), p1.table_sql(source, table)
        if table == OWNER and not any(col[0] == "configRevision" for col in columns):
            columns, sql = expanded_shape(columns, sql)
        if (p1.column_shape(target, table) != sorted(columns, key=lambda col: col[0]) or
                p1.sql_tokens(p1.table_sql(target, table)) != p1.sql_tokens(sql) or
                p1.index_shape(target, table) != p1.index_shape(source, table)):
            errors.append({"kind": "target_structure", "table": table})
        if table == OWNER:
            before = {r["id"]: r for r in p1.rows(source, OWNER)}
            for current in p1.rows(target, OWNER):
                old = before.get(current["id"])
                if not old:
                    errors.append({"kind": "unexpected_template"}); continue
                if current.get("configFormatVersion") != 1 or current.get("configRevision") != old.get("configRevision", 0):
                    errors.append({"kind": "target_config_version"})
                for key, value in old.items():
                    if current.get(key) != value:
                        errors.append({"kind": "template_field_changed", "field": key})
                for legacy, field in CONFIGS.items():
                    try:
                        values = embedded(current, field)
                        reference = embedded(old, field) if field in old else legacy_config(source, legacy, old["id"])
                        if values != reference:
                            errors.append({"kind": "configuration_mismatch", "table": legacy, "templateHash": p1.digest(old["id"])})
                    except (ValueError, TypeError):
                        errors.append({"kind": "invalid_target_config"})
            if len(p1.rows(target, OWNER)) != len(before):
                errors.append({"kind": "missing_template"})
        elif p1.ordered(p1.rows(source, table)) != p1.ordered(p1.rows(target, table)):
            errors.append({"kind": "row_mismatch", "table": table})
    original_history = p1.rows(source, "_prisma_migrations")
    added = {r["migration_name"] for r in p1.rows(target, "_prisma_migrations")} - {r["migration_name"] for r in original_history}
    wanted = {EXPAND} if not any(c[0] == "configRevision" for c in p1.column_shape(source, OWNER)) else set()
    wanted |= {CONTRACT} if contraction else set()
    if added != wanted or p1.ordered([r for r in p1.rows(target, "_prisma_migrations") if r["migration_name"] not in added]) != p1.ordered(original_history):
        errors.append({"kind": "migration_history_changed"})
    for row in p1.rows(target, "_prisma_migrations"):
        if row["migration_name"] in added:
            path = ROOT / "db/prisma/migrations" / EXPAND / "migration.sql" if row["migration_name"] == EXPAND else HERE / "p2a-migrations" / CONTRACT / "migration.sql"
            if not row["finished_at"] or row["checksum"] != p1.file_hash(path):
                errors.append({"kind": "invalid_migration_receipt"})
    if p1.ordered([list(r) for r in source.execute("PRAGMA foreign_key_check")]) != p1.ordered([list(r) for r in target.execute("PRAGMA foreign_key_check")]):
        errors.append({"kind": "foreign_key_findings_changed"})
    if [r[0] for r in target.execute("PRAGMA integrity_check")] != ["ok"]:
        errors.append({"kind": "target_integrity"})
    return {"formatVersion": 1, "ready": not errors, "businessTables": len(p1.tables(target)), "contraction": contraction,
            "preservedExistingForeignKeyFindings": len(list(source.execute("PRAGMA foreign_key_check"))),
            "archiveCounts": {t: len(archived["tables"][t]["rows"]) for t in CONFIGS}, "errors": errors}


def convert(source, target, run_dir, contraction=False, review=None):
    target, run = p1.artifacts(target), p1.artifacts(run_dir)
    if target == Path(source).resolve() or target.exists():
        raise ValueError("Target must be a new file different from source")
    run.mkdir(mode=0o700, parents=True, exist_ok=False)
    frozen = run / "source.db"
    p1.snapshot(source, frozen)
    src = p1.readonly(frozen)
    try:
        report = p1.reviewed(preflight(src), review)
        p1.write_json(run / "preflight.json", report)
        if not report["ready"]:
            raise ValueError("P2a preflight blocked; source unchanged")
        p1.write_json(run / "archive.json", archive(src))
        p1.write_json(run / "archive-manifest.json", {"sha256": p1.file_hash(run / "archive.json"), "sourceDataSha256": report["sourceDataSha256"]})
        p1.snapshot(frozen, target)
        history = run / "migrations"; history.mkdir()
        migrations = {name: ROOT / "db/prisma/migrations" / name / "migration.sql" for name in p1.SCHEMA["migrations"]}
        if report["sourceVersion"] == "p1-87":
            migrations[p1.MIGRATION] = HERE / "p1-migrations" / p1.MIGRATION / "migration.sql"
        migrations[EXPAND] = ROOT / "db/prisma/migrations" / EXPAND / "migration.sql"
        if contraction:
            migrations[CONTRACT] = HERE / "p2a-migrations" / CONTRACT / "migration.sql"
        for name, original in migrations.items():
            if name in p1.SCHEMA["migrations"] and p1.file_hash(original) != p1.SCHEMA["migrations"][name]:
                raise ValueError("Historical migration file changed: " + name)
            (history / name).mkdir(); shutil.copyfile(original, history / name / "migration.sql")
        (history / "migration_lock.toml").write_text('provider = "sqlite"\n')
        config = run / "prisma.config.ts"
        config.write_text('const config = {schema: ' + json.dumps(str(ROOT / "db/prisma/schema.prisma")) + ', migrations:{path:' + json.dumps(str(history)) + '}, datasource:{url:' + json.dumps("file:" + str(target)) + '}};\nexport default config;\n')
        with (run / "migrate.log").open("w") as log:
            result = subprocess.run(["pnpm", "exec", "prisma", "migrate", "deploy", "--config", str(config)], cwd=ROOT,
                                    env={**os.environ, "DATABASE_URL": "file:" + str(target), "NOTIFICATION_SCHEDULER_ENABLED": "false"}, stdout=log, stderr=subprocess.STDOUT)
        if result.returncode:
            raise ValueError("Prisma migration failed; preserve target and inspect migrate.log")
        if p1.file_hash(run / "archive.json") != json.loads((run / "archive-manifest.json").read_text())["sha256"]:
            raise ValueError("Archive checksum changed")
        dst = p1.readonly(target)
        try:
            result = validate(src, dst, json.loads((run / "archive.json").read_text()), contraction)
            p1.write_json(run / "validation.json", result)
            if not result["ready"]:
                raise ValueError("P2a validation failed: " + p1.canonical(result["errors"]))
            return result
        finally:
            dst.close()
    finally:
        src.close(); frozen.chmod(0o400)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["preflight", "prepare", "import", "validate"])
    parser.add_argument("--source", required=True)
    parser.add_argument("--target")
    parser.add_argument("--output", required=True)
    parser.add_argument("--review")
    parser.add_argument("--archive")
    parser.add_argument("--expanded-only", action="store_true", help="Validate expansion without contraction")
    args = parser.parse_args()
    try:
        if args.command in ("prepare", "import"):
            if not args.target: raise ValueError("--target required")
            result = convert(args.source, args.target, args.output, args.command == "import", args.review)
        else:
            src = p1.readonly(args.source)
            try:
                src.execute("BEGIN")
                if args.command == "preflight":
                    result = p1.reviewed(preflight(src), args.review)
                else:
                    if not args.target or not args.archive: raise ValueError("--target and --archive required")
                    dst = p1.readonly(args.target)
                    try:
                        dst.execute("BEGIN")
                        result = validate(src, dst, json.loads(Path(args.archive).read_text()), not args.expanded_only)
                    finally: dst.close()
                p1.write_json(args.output, result)
            finally: src.close()
        print(p1.canonical({key: result[key] for key in ["ready", "businessTables", "contraction"] if key in result} |
                           {"errorKinds": [e["kind"] for e in result.get("errors", [])]}))
        return 0 if result["ready"] else 1
    except (ValueError, OSError, sqlite3.Error) as error:
        print(str(error), file=sys.stderr); return 1


if __name__ == "__main__":
    sys.exit(main())
