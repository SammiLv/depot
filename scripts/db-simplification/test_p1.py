"""P1 integration tests using only synthetic records and isolated SQLite files."""
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("p1", HERE / "p1.py")
p1 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p1)


def insert(conn, table, **data):
    # Fixture defaults, never used to fill or repair production records.
    for name, kind, required, default, primary in p1.column_shape(conn, table):
        if name not in data and (required or primary) and default is None:
            data[name] = ("2026-12-01T00:00:00Z" if kind == "DATETIME" else
                          1 if kind in ("INTEGER", "REAL", "BOOLEAN") else "fixture")
    conn.execute("INSERT INTO " + p1.quote(table) + " (" + ",".join(map(p1.quote, data)) + ") VALUES (" + ",".join("?" for _ in data) + ")", list(data.values()))


def fixture(path, empty=False, baseline=None):
    schema = baseline if baseline is not None else p1.SCHEMA
    conn = sqlite3.connect(path)
    for item in schema["tables"].values():
        conn.execute(item["sql"])
        for index in item["indexes"]:
            conn.execute(index)
    conn.execute(schema["migrationTableSql"])
    for i, (name, checksum) in enumerate(schema["migrations"].items()):
        conn.execute('INSERT INTO _prisma_migrations (id,checksum,migration_name,started_at,finished_at,applied_steps_count) VALUES (?,?,?,?,?,1)',
                     (str(i), checksum, name, "2026-12-01T00:00:00Z", "2026-12-01T00:00:01Z"))
    if not empty:
        for node, kind, parent in [("test-root", "ROOT", None), ("test-dept", "DEPARTMENT", "test-root"), ("test-team", "TEAM", "test-dept")]:
            insert(conn, "OrgNode", id=node, name=node, nodeType=kind, parentId=parent)
        for i, (ancestor, descendant, depth) in enumerate([
            ("test-root", "test-root", 0), ("test-root", "test-dept", 1), ("test-root", "test-team", 2),
            ("test-dept", "test-dept", 0), ("test-dept", "test-team", 1), ("test-team", "test-team", 0),
        ]):
            insert(conn, "OrgClosure", id="closure-" + str(i), ancestorId=ancestor, descendantId=descendant, depth=depth)
        for role in ["ADMIN", "DEPARTMENT_MANAGER", "TEAM_LEADER", "MEMBER"]:
            insert(conn, "User", id="user-" + role, name="synthetic", roleType=role, orgNodeId="test-team")
        for index, (code, ability) in enumerate(p1.PERMISSIONS.items()):
            insert(conn, "AnnualGoalPermission", id="permission-" + str(index), code=code, name=code, description=code)
            for role in ["ADMIN", "DEPARTMENT_MANAGER", "TEAM_LEADER", "MEMBER"]:
                insert(conn, "RoleAnnualGoalPermission", id=f"legacy-{index}-{role}", roleType=role, annualGoalPermissionId="permission-" + str(index), allowed=(role != "MEMBER"))
                if role != "MEMBER" or index in (0, 2, 4):
                    insert(conn, "OrgPermissionGrant", id=f"grant-{index}-{role}", moduleKey="ANNUAL_GOAL", abilityKey=ability,
                           scopeType="ALL" if role == "ADMIN" else "SUBTREE" if role == "DEPARTMENT_MANAGER" else "NODE", subjectType="ROLE", roleType=role,
                           orgNodeId=None if role == "ADMIN" else "test-dept" if role == "DEPARTMENT_MANAGER" else "test-team")
        insert(conn, "OrgPermissionGrant", id="individual-grant", moduleKey="ANNUAL_GOAL", abilityKey="EDIT_ANNUAL_GOAL_TEAM_PLANS", scopeType="NODE", subjectType="USER", userId="user-MEMBER", orgNodeId="test-team")
        insert(conn, "BusinessAssessmentRule", id="rule", scopeKey="fixture", deletedAt="2026-12-01T00:00:00Z")
        insert(conn, "BusinessAssessmentRuleSubject", id="rule-subject", ruleId="rule", code="subject", name="subject", scoringType="NUMERIC")
        insert(conn, "BusinessAssessmentPassingStandard", id="standard", ruleSubjectId="rule-subject", scopeType="ORG_NODE", scopeId="test-team", scoringType="NUMERIC", passingNumericScore=80)
        insert(conn, "BusinessAssessmentCycle", id="cycle", year=2026, quarter=4, name="synthetic", departmentOrgNodeId="test-dept", createdById="user-ADMIN")
        insert(conn, "AuditEvent", id="audit-native", module="TALENT", actionCode="FIXTURE", actionName="synthetic")
    conn.commit()
    conn.close()


class PreflightDiagnosticsTests(unittest.TestCase):
    def test_crlf_history_matches_only_verified_baseline_content(self):
        name, expected = next(iter(p1.SCHEMA["migrations"].items()))
        path = p1.ROOT / "db/prisma/migrations" / name / "migration.sql"
        baseline = p1.historical_migration_bytes(path, expected)
        crlf = baseline.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
        checksum = p1.hashlib.sha256(crlf).hexdigest()
        with sqlite3.connect(self.path) as conn:
            conn.execute('UPDATE _prisma_migrations SET checksum=? WHERE migration_name=?', (checksum, name))
        self.assertTrue(self.report()["ready"])
        with mock.patch.object(Path, "read_bytes", return_value=crlf):
            self.assertEqual(p1.historical_migration_bytes(path, expected), baseline)
        with mock.patch.object(Path, "read_bytes", return_value=crlf + b"-- edited"):
            self.assertFalse(p1.historical_checksum_matches(name, checksum, expected))
            with self.assertRaises(ValueError):
                p1.historical_migration_bytes(path, expected)

    def test_baseline_and_reports_use_utf8_under_windows_default_encoding(self):
        original_read = Path.read_text

        def windows_read(path, *args, **kwargs):
            kwargs.setdefault("encoding", "cp936")
            return original_read(path, *args, **kwargs)

        with mock.patch.object(Path, "read_text", windows_read):
            spec = importlib.util.spec_from_file_location("p1_windows", HERE / "p1.py")
            windows = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(windows)
        self.assertEqual(windows.SCHEMA, p1.SCHEMA)
        report_path = Path(self.directory.name) / "utf8.json"
        report = {"reason": "中文审核依据与员工归档 🧪"}
        real_fdopen = os.fdopen

        def windows_fdopen(*args, **kwargs):
            kwargs.setdefault("encoding", "cp936")
            return real_fdopen(*args, **kwargs)

        with mock.patch.object(os, "fdopen", windows_fdopen):
            windows.write_json(report_path, report)
        self.assertEqual(json.loads(report_path.read_bytes().decode("utf-8")), report)
        self.assertNotIn(b"\r\n", report_path.read_bytes())

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="depot-p1-diagnostics-")
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "source.db"
        fixture(self.path, empty=True)

    def report(self):
        conn = p1.readonly(self.path)
        try:
            return p1.preflight(conn)
        finally:
            conn.close()

    def test_extra_column_reports_definition_without_allowing_review(self):
        with sqlite3.connect(self.path) as conn:
            conn.execute('ALTER TABLE Project ADD COLUMN deploymentOnly TEXT')
        report = self.report()
        self.assertFalse(report["ready"])
        finding = next(e for e in report["errors"] if e["kind"] == "unsupported_structure")
        self.assertEqual(finding["table"], "Project")
        self.assertEqual(finding["details"]["columns"]["extra"], ["deploymentOnly"])
        self.assertIn("deploymentOnly", finding["details"]["tableSql"]["actual"])
        self.assertNotIn("deploymentOnly", finding["details"]["tableSql"]["expected"])
        review = Path(self.directory.name) / "review.json"
        review.write_text(json.dumps({"sourceDataSha256": report.get("sourceDataSha256"),
                                      "acceptedFindings": [{"finding": finding, "reason": "test"}]}))
        with self.assertRaises(ValueError):
            p1.reviewed(report, review)

    def test_index_difference_is_separate_from_column_or_ddl_difference(self):
        with sqlite3.connect(self.path) as conn:
            conn.execute('CREATE INDEX deployment_only_idx ON Project(id)')
        report = self.report()
        self.assertFalse(report["ready"])
        finding = next(e for e in report["errors"] if e["kind"] == "unsupported_structure")
        self.assertEqual(set(finding["details"]), {"indexes"})
        self.assertEqual(len(finding["details"]["indexes"]["extra"]), 1)
        self.assertEqual(finding["details"]["indexes"]["missing"], [])

    def test_history_difference_lists_missing_and_extra_names(self):
        original = next(iter(p1.SCHEMA["migrations"]))
        with sqlite3.connect(self.path) as conn:
            conn.execute('UPDATE _prisma_migrations SET migration_name=? WHERE migration_name=?',
                         ("deployment_only", original))
        report = self.report()
        self.assertFalse(report["ready"])
        finding = next(e for e in report["errors"] if e["kind"] == "unsupported_migration_history")
        self.assertEqual(finding["missing"], [original])
        self.assertEqual(finding["extra"], ["deployment_only"])


class ConversionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory(prefix="depot-p1-tests-")
        cls.base = Path(cls.directory.name)
        cls.source = cls.base / "source.db"
        cls.target = cls.base / "target.db"
        fixture(cls.source)
        p1.import_database(cls.source, cls.target, cls.base / "import")

    @classmethod
    def tearDownClass(cls):
        cls.directory.cleanup()

    def source_copy(self):
        path = self.base / (self.id().split(".")[-1] + ".db")
        p1.snapshot(self.source, path)
        return path

    def report(self, path):
        conn = p1.readonly(path)
        try:
            return p1.preflight(conn)
        finally:
            conn.close()

    def test_every_surviving_row_and_full_archive_match(self):
        report = json.loads((self.base / "import/validation.json").read_text())
        self.assertTrue(report["ready"])
        self.assertEqual(report["businessTables"], 87)
        self.assertTrue(all(n > 0 for n in report["archiveCounts"].values()))

    def test_source_is_unchanged(self):
        src, frozen = p1.readonly(self.source), p1.readonly(self.base / "import/source.db")
        try:
            self.assertEqual(p1.data_fingerprint(src), p1.data_fingerprint(frozen))
        finally:
            src.close()
            frozen.close()

    def test_prisma_deploy_repeat_is_noop(self):
        conn = p1.readonly(self.target)
        try:
            before = p1.data_fingerprint(conn)
        finally:
            conn.close()
        config = self.base / "import/prisma.config.ts"
        process = subprocess.run(["pnpm", "exec", "prisma", "migrate", "deploy", "--config", str(config)], cwd=p1.ROOT, capture_output=True, text=True)
        self.assertEqual(process.returncode, 0, process.stderr[-2000:])
        conn = p1.readonly(self.target)
        try:
            self.assertEqual(p1.data_fingerprint(conn), before)
        finally:
            conn.close()

    def test_prepare_archives_without_retiring_tables(self):
        run = p1.prepare(self.source, self.base / "prepared")
        conn = p1.readonly(run / "source.db")
        try:
            self.assertEqual(len(p1.tables(conn)), 92)
        finally:
            conn.close()
        self.assertTrue((run / "archive.json").exists())
        self.assertFalse((run / "migrations").exists())

    def test_existing_target_is_never_overwritten(self):
        with self.assertRaisesRegex(ValueError, "new file"):
            p1.import_database(self.source, self.target, self.base / "duplicate")

    def test_source_cannot_be_target(self):
        with self.assertRaisesRegex(ValueError, "new file"):
            p1.import_database(self.source, self.source, self.base / "same-path")

    def test_unmapped_table_blocks(self):
        path = self.source_copy()
        with sqlite3.connect(path) as conn:
            conn.execute("CREATE TABLE Unknown(id TEXT)")
        self.assertFalse(self.report(path)["ready"])

    def test_unmapped_index_blocks(self):
        path = self.source_copy()
        with sqlite3.connect(path) as conn:
            conn.execute("CREATE INDEX Unexpected ON BusinessAssessmentCycle(name)")
        self.assertIn("unsupported_structure", [e["kind"] for e in self.report(path)["errors"]])

    def test_unmapped_trigger_blocks(self):
        path = self.source_copy()
        with sqlite3.connect(path) as conn:
            conn.execute("CREATE TRIGGER Unexpected AFTER UPDATE ON BusinessAssessmentCycle BEGIN SELECT 1; END")
        self.assertIn("unsupported_views_or_triggers", [e["kind"] for e in self.report(path)["errors"]])

    def test_non_null_legacy_reference_stops_before_target_creation(self):
        path = self.source_copy()
        with sqlite3.connect(path) as conn:
            conn.execute("UPDATE BusinessAssessmentCycle SET ruleId='rule'")
        target = self.base / "blocked.db"
        with self.assertRaisesRegex(ValueError, "Preflight blocked"):
            p1.import_database(path, target, self.base / "blocked-import")
        self.assertFalse(target.exists())

    def test_sql_guard_rejects_non_null_reference_before_any_drop(self):
        path = self.source_copy()
        conn = sqlite3.connect(path)
        try:
            conn.execute("UPDATE BusinessAssessmentCycle SET ruleId='rule'")
            conn.commit()
            sql = (HERE / "p1-migrations" / p1.MIGRATION / "migration.sql").read_text()
            with self.assertRaises(sqlite3.IntegrityError):
                conn.executescript(sql)
            conn.rollback()
            self.assertEqual(len(p1.tables(conn)), 92)
            self.assertEqual(conn.execute("SELECT ruleId FROM BusinessAssessmentCycle").fetchone()[0], "rule")
        finally:
            conn.close()

    def test_malformed_snapshot_blocks(self):
        path = self.source_copy()
        with sqlite3.connect(path) as conn:
            conn.execute("UPDATE BusinessAssessmentCycle SET passingStandardsJson='{}'")
        self.assertIn("invalid_cycle_snapshot", [e["kind"] for e in self.report(path)["errors"]])

    def test_unknown_permission_blocks(self):
        path = self.source_copy()
        with sqlite3.connect(path) as conn:
            conn.execute("UPDATE AnnualGoalPermission SET code='unknown' WHERE id='permission-0'")
        self.assertIn("unknown_legacy_permission", [e["kind"] for e in self.report(path)["errors"]])

    def test_implicit_business_orphan_blocks(self):
        path = self.source_copy()
        with sqlite3.connect(path) as conn:
            conn.execute("UPDATE BusinessAssessmentRuleSubject SET ruleId='missing'")
        self.assertIn("business_reference", [e["kind"] for e in self.report(path)["errors"]])

    def test_history_checksum_mismatch_blocks_by_default(self):
        path = self.source_copy()
        with sqlite3.connect(path) as conn:
            conn.execute("UPDATE _prisma_migrations SET checksum='changed' WHERE id='0'")
        self.assertIn("migration_checksum_mismatch", [e["kind"] for e in self.report(path)["errors"]])

    def test_unfinished_history_blocks(self):
        path = self.source_copy()
        with sqlite3.connect(path) as conn:
            conn.execute("UPDATE _prisma_migrations SET finished_at=NULL WHERE id='0'")
        self.assertIn("unfinished_migration", [e["kind"] for e in self.report(path)["errors"]])

    def test_review_cannot_approve_another_snapshot_or_schema_error(self):
        report = self.report(self.source)
        other = self.base / "wrong-review.json"
        p1.write_json(other, {"sourceDataSha256": "other", "acceptedFindings": []})
        with self.assertRaisesRegex(ValueError, "does not match"):
            p1.reviewed(report, other)
        report["errors"] = [{"kind": "unsupported_structure", "table": "User"}]
        wrong = self.base / "schema-review.json"
        p1.write_json(wrong, {"sourceDataSha256": report["sourceDataSha256"], "acceptedFindings": [{"finding": report["errors"][0], "reason": "not allowed"}]})
        with self.assertRaisesRegex(ValueError, "Only exact"):
            p1.reviewed(report, wrong)

    def test_reviewed_untouched_orphan_is_preserved(self):
        path = self.source_copy()
        with sqlite3.connect(path) as conn:
            insert(conn, "PersonalKpi", id="orphan", userId="missing-user", year=2026, quarter=1)
        report = self.report(path)
        self.assertEqual([e["kind"] for e in report["errors"]], ["foreign_keys"])
        review = self.base / "orphan-review.json"
        p1.write_json(review, {"sourceDataSha256": report["sourceDataSha256"], "acceptedFindings": [{"finding": report["errors"][0], "reason": "Preserve existing unrelated KPI; no source repair in P1"}]})
        result = p1.import_database(path, self.base / "reviewed.db", self.base / "reviewed-import", review)
        self.assertTrue(result["ready"])
        self.assertEqual(result["preservedExistingForeignKeyFindings"], 1)

    def test_archive_tampering_is_detected(self):
        src, dst = p1.readonly(self.source), p1.readonly(self.target)
        try:
            archived = json.loads((self.base / "import/archive.json").read_text())
            archived["tables"]["BusinessAssessmentRule"]["rows"][0]["totalKpiScore"] = 999
            self.assertFalse(p1.validate(src, dst, archived)["ready"])
        finally:
            src.close()
            dst.close()

    def test_surviving_data_change_is_detected(self):
        path = self.base / "changed-target.db"
        p1.snapshot(self.target, path)
        with sqlite3.connect(path) as conn:
            conn.execute("UPDATE AuditEvent SET actionName='changed'")
        src, dst = p1.readonly(self.source), p1.readonly(path)
        try:
            report = p1.validate(src, dst, json.loads((self.base / "import/archive.json").read_text()))
            self.assertIn({"kind": "row_mismatch", "table": "AuditEvent"}, report["errors"])
        finally:
            src.close()
            dst.close()

    def test_wal_snapshot_includes_committed_wal_data(self):
        path = self.source_copy()
        conn = sqlite3.connect(path)
        try:
            conn.execute("PRAGMA journal_mode=WAL")
            insert(conn, "AuditEvent", id="wal-event", module="TALENT", actionCode="WAL", actionName="synthetic")
            conn.commit()
            self.assertTrue(Path(str(path) + "-wal").exists())
            backup = self.base / "wal-backup.db"
            p1.snapshot(path, backup)
            copied = sqlite3.connect(backup)
            try:
                self.assertEqual(copied.execute("SELECT count(*) FROM AuditEvent WHERE id='wal-event'").fetchone()[0], 1)
            finally:
                copied.close()
        finally:
            conn.close()

    def test_sensitive_artifacts_cannot_be_written_to_tracked_paths(self):
        with self.assertRaisesRegex(ValueError, "ignored db/backups"):
            p1.write_json(p1.ROOT / "requirements/must-not-create.json", {"private": True})

    def test_runtime_permissions_match_compat_and_cleaned_schemas(self):
        outputs = []
        for label, original in [("before", self.source), ("after", self.target)]:
            db, output = self.base / (label + ".db"), self.base / (label + ".json")
            p1.snapshot(original, db)
            env = {**os.environ, "DATABASE_URL": "file:" + str(db), "NODE_ENV": "production", "NOTIFICATION_SCHEDULER_ENABLED": "false"}
            result = subprocess.run(["node", "--import", "tsx", "scripts/db-simplification/permission-snapshot.ts", str(output), "--pages"], cwd=p1.ROOT, env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr[-2000:])
            outputs.append(json.loads(output.read_text()))
        self.assertEqual(outputs[0], outputs[1])
        self.assertEqual(len(outputs[0]), 20)

    def test_existing_matrix_integration_runs_on_87_tables(self):
        source, target = self.base / "empty.db", self.base / "matrix.db"
        fixture(source, empty=True)
        result = p1.import_database(source, target, self.base / "matrix-import")
        self.assertEqual(result["businessTables"], 87)
        env = {**os.environ, "DATABASE_URL": "file:" + str(target), "NODE_ENV": "production", "NOTIFICATION_SCHEDULER_ENABLED": "false"}
        process = subprocess.run(["node", "--import", "tsx", "--test", "src/server/organization/permission-matrix-sync.integration.test.ts"], cwd=p1.ROOT, env=env, capture_output=True, text=True)
        self.assertEqual(process.returncode, 0, process.stderr[-2000:] + process.stdout[-2000:])


if __name__ == "__main__":
    unittest.main()
