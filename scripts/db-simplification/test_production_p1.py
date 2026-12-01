"""Synthetic coverage for the explicitly selected production P1 baseline."""
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

from test_p1 import fixture, insert, p1


class ProductionBaselineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory(prefix="depot-production-p1-")
        cls.base = Path(cls.directory.name)
        cls.schema = p1.load_baseline("production-v1")
        cls.source = cls.base / "source.db"
        cls.target = cls.base / "p1.db"
        fixture(cls.source, baseline=cls.schema)
        with sqlite3.connect(cls.source) as conn:
            insert(conn, "Project", id="project", ownerId="user-ADMIN",
                   createdById="user-ADMIN", productGoalId="retained-legacy-goal")
        cls.result = p1.import_database(cls.source, cls.target, cls.base / "import", baseline=cls.schema)

    @classmethod
    def tearDownClass(cls):
        cls.directory.cleanup()

    def report(self, path, baseline):
        conn = p1.readonly(path)
        try:
            return p1.preflight(conn, baseline)
        finally:
            conn.close()

    def test_default_remains_strict_and_profiles_are_not_interchangeable(self):
        self.assertTrue(self.report(self.source, self.schema)["ready"])
        self.assertFalse(self.report(self.source, p1.SCHEMA)["ready"])
        local = self.base / "local.db"
        fixture(local)
        self.assertFalse(self.report(local, self.schema)["ready"])

    def test_conversion_preserves_legacy_values_and_existing_fk_definitions(self):
        self.assertTrue(self.result["ready"])
        self.assertEqual(self.result["businessTables"], 87)
        self.assertEqual(len(self.result["preservedSchemaDifferences"]), 4)
        conn = p1.readonly(self.target)
        try:
            self.assertEqual(conn.execute('SELECT productGoalId FROM Project').fetchone()[0], "retained-legacy-goal")
            for table in ["PersonalKpi", "PersonalKpiActionLog", "KpiRatingAdjustmentLog"]:
                self.assertEqual(list(conn.execute('PRAGMA foreign_key_list(' + p1.quote(table) + ')')), [])
        finally:
            conn.close()

    def test_missing_physical_constraints_still_have_logical_reference_guards(self):
        for table, field in [("PersonalKpi", "userId"), ("PersonalKpiActionLog", "personalKpiId"),
                             ("KpiRatingAdjustmentLog", "personalKpiId")]:
            with self.subTest(table=table):
                source = self.base / (table + ".db")
                p1.snapshot(self.source, source)
                with sqlite3.connect(source) as conn:
                    insert(conn, table, id="orphan", **{field: "missing-parent"})
                report = self.report(source, self.schema)
                self.assertFalse(report["ready"])
                self.assertTrue(any(e["kind"] == "business_reference" and e["table"] == table for e in report["errors"]))
                target = self.base / (table + "-blocked.db")
                with self.assertRaisesRegex(ValueError, "Preflight blocked"):
                    p1.import_database(source, target, self.base / (table + "-import"), baseline=self.schema)
                self.assertFalse(target.exists())

    def test_unknown_production_column_still_blocks(self):
        source = self.base / "changed.db"
        p1.snapshot(self.source, source)
        with sqlite3.connect(source) as conn:
            conn.execute('ALTER TABLE Project ADD COLUMN unreviewed TEXT')
        report = self.report(source, self.schema)
        self.assertFalse(report["ready"])
        self.assertTrue(any(e["kind"] == "unsupported_structure" and e["table"] == "Project" for e in report["errors"]))

    def test_empty_required_parent_id_is_not_treated_as_unset(self):
        source = self.base / "empty-parent.db"
        p1.snapshot(self.source, source)
        with sqlite3.connect(source) as conn:
            insert(conn, "PersonalKpi", id="empty-user", userId="")
        report = self.report(source, self.schema)
        self.assertTrue(any(e["kind"] == "business_reference" and e["table"] == "PersonalKpi" for e in report["errors"]))

    def test_cli_uses_same_baseline_for_validation(self):
        output = self.base / "cli-validation.json"
        process = subprocess.run([sys.executable, "-B", str(p1.HERE / "p1.py"), "validate",
                                  "--baseline", "production-v1", "--source", str(self.source),
                                  "--target", str(self.target), "--archive", str(self.base / "import/archive.json"),
                                  "--output", str(output)], capture_output=True, text=True)
        self.assertEqual(process.returncode, 0, process.stderr)
        self.assertTrue(json.loads(output.read_text(encoding="utf-8"))["ready"])
        source, target = p1.readonly(self.source), p1.readonly(self.target)
        try:
            archived = json.loads((self.base / "import/archive.json").read_text(encoding="utf-8"))
            self.assertFalse(p1.validate(source, target, archived)["ready"])
        finally:
            source.close()
            target.close()


if __name__ == "__main__":
    unittest.main()
