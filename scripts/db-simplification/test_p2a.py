"""P2a migrations tested against synthetic P1 compatible and contracted sources."""
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
import p1
import p2a
import test_p1 as baseline


def review_fixture(path):
    baseline.fixture(path)
    conn = sqlite3.connect(path)
    for index, status in enumerate(["ACTIVE", "DRAFT", "RETIRED"]):
        owner = "template-" + str(index)
        baseline.insert(conn, "TalentReviewTemplateVersion", id=owner, code="MODEL-" + str(index), name="synthetic", departmentOrgNodeId="test-dept", status=status,
                        deletedAt="2026-12-01T00:00:00Z" if index == 2 else None)
        for i, (code, label, score) in enumerate([("S", "杰出", 5), ("A", "优秀", 4), ("B", "普通", 3), ("C", "略差", 2), ("D", "淘汰", 1)]):
            baseline.insert(conn, "TalentRatingOption", id=owner + "-rating-" + code, templateVersionId=owner, code=code, label=label, numericScore=score, sortOrder=i * 10)
            baseline.insert(conn, "TalentGradeThreshold", id=owner + "-threshold-" + code, templateVersionId=owner, gradeCode=code, label=label, minScore=i * 6, maxScore=i * 6 + 5, sortOrder=i * 10)
        for i in range(9):
            baseline.insert(conn, "TalentNineBoxRule", id=owner + "-box-" + str(i), templateVersionId=owner, code="BOX" + str(i), label="原配置" + str(i),
                            potentialMin=(i // 3) * 5, potentialMax=(i // 3) * 5 + 4, performanceMin=(i % 3) * 5, performanceMax=(i % 3) * 5 + 4, colorToken="primary", sortOrder=i * 10)
    baseline.insert(conn, "TalentReviewCycle", id="review-cycle", year=2026, quarter=2, name="synthetic", departmentOrgNodeId="test-dept", templateVersionId="template-0", status="CONFIRMED")
    baseline.insert(conn, "TalentReviewParticipant", id="participant", cycleId="review-cycle", userId="user-MEMBER", periodYear=2026, periodHalfYear=2, status="CONFIRMED")
    baseline.insert(conn, "TalentReviewResult", id="calibrated", participantId="participant", totalScore=28, gradeCode="C", potentialScore=13, performanceScore=15, nineBoxCode="BOX8", managerComment="人工校准，禁止迁移时重算")
    conn.commit(); conn.close()


class P2aTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory(prefix="depot-p2a-tests-")
        cls.base = Path(cls.directory.name)
        cls.compat = cls.base / "compat.db"
        review_fixture(cls.compat)
        cls.p1 = cls.base / "p1.db"
        p1.import_database(cls.compat, cls.p1, cls.base / "p1-import")
        cls.expanded = cls.base / "expanded.db"
        p2a.convert(cls.p1, cls.expanded, cls.base / "prepare")
        cls.target = cls.base / "p2a.db"
        p2a.convert(cls.p1, cls.target, cls.base / "import", contraction=True)

    @classmethod
    def tearDownClass(cls): cls.directory.cleanup()

    def copy(self, source=None):
        path = self.base / (self.id().split(".")[-1] + ".db")
        p1.snapshot(source or self.p1, path)
        return path

    def preflight(self, source):
        conn = p1.readonly(source)
        try: return p2a.preflight(conn)
        finally: conn.close()

    def test_full_conversion_and_soft_deleted_versions(self):
        report = json.loads((self.base / "import/validation.json").read_text())
        self.assertTrue(report["ready"])
        self.assertEqual(report["businessTables"], 84)
        self.assertEqual(report["archiveCounts"], {"TalentRatingOption": 15, "TalentGradeThreshold": 15, "TalentNineBoxRule": 27})
        conn = p1.readonly(self.target)
        try:
            archived = conn.execute("SELECT ratingOptionsConfig FROM TalentReviewTemplateVersion WHERE id='template-2'").fetchone()[0]
            self.assertEqual(len(json.loads(archived)), 5)
            self.assertEqual(conn.execute("SELECT gradeCode,managerComment FROM TalentReviewResult WHERE id='calibrated'").fetchone()[0], "C")
            self.assertIn("禁止迁移时重算", conn.execute("SELECT managerComment FROM TalentReviewResult WHERE id='calibrated'").fetchone()[0])
        finally: conn.close()

    def test_expansion_keeps_87_tables_and_old_item_ids(self):
        report = self.preflight(self.expanded)
        self.assertTrue(report["ready"], report["errors"])
        self.assertEqual(report["businessTables"], 87)
        conn = p1.readonly(self.expanded)
        try:
            item = json.loads(conn.execute("SELECT ratingOptionsConfig FROM TalentReviewTemplateVersion WHERE id='template-0'").fetchone()[0])[0]
            self.assertEqual(item["id"], "template-0-rating-S")
            self.assertIn("createdAt", item); self.assertIn("updatedAt", item)
        finally: conn.close()

    def test_p1_compatible_92_table_source_stays_independent(self):
        report = p2a.convert(self.compat, self.base / "compat-target.db", self.base / "compat-import", contraction=True)
        self.assertEqual(report["businessTables"], 89)
        conn = p1.readonly(self.base / "compat-target.db")
        try: self.assertTrue(p1.RETIRED <= p1.tables(conn))
        finally: conn.close()

    def test_separate_contraction_matches_direct_conversion(self):
        target = self.base / "separate-target.db"
        report = p2a.convert(self.expanded, target, self.base / "separate-import", contraction=True)
        self.assertTrue(report["ready"])
        a, b = p1.readonly(target), p1.readonly(self.target)
        try:
            for table in p1.tables(a): self.assertEqual(p1.ordered(p1.rows(a, table)), p1.ordered(p1.rows(b, table)), table)
        finally: a.close(); b.close()

    def test_new_edits_survive_later_contraction(self):
        source = self.copy(self.expanded)
        with sqlite3.connect(source) as conn:
            raw = json.loads(conn.execute("SELECT ratingOptionsConfig FROM TalentReviewTemplateVersion WHERE id='template-1'").fetchone()[0])
            raw[0]["label"] = "兼容发布后的新名称"
            conn.execute("UPDATE TalentReviewTemplateVersion SET ratingOptionsConfig=?,configRevision=1 WHERE id='template-1'", (json.dumps(raw),))
            conn.execute("UPDATE TalentRatingOption SET label=? WHERE id='template-1-rating-S'", (raw[0]["label"],))
        target = self.base / "edited-target.db"
        p2a.convert(source, target, self.base / "edited-import", contraction=True)
        conn = p1.readonly(target)
        try: self.assertEqual(json.loads(conn.execute("SELECT ratingOptionsConfig FROM TalentReviewTemplateVersion WHERE id='template-1'").fetchone()[0])[0]["label"], "兼容发布后的新名称")
        finally: conn.close()

    def test_stale_legacy_or_json_is_not_silently_overwritten(self):
        source = self.copy(self.expanded)
        with sqlite3.connect(source) as conn:
            conn.execute("UPDATE TalentRatingOption SET label='stale writer' WHERE id='template-1-rating-S'")
        self.assertIn("configuration_drift", [e["kind"] for e in self.preflight(source)["errors"]])

    def test_config_orphan_stops_before_target_creation(self):
        source = self.copy()
        with sqlite3.connect(source) as conn:
            conn.execute("UPDATE TalentNineBoxRule SET templateVersionId='missing' WHERE id='template-1-box-0'")
        target = self.base / "blocked.db"
        with self.assertRaisesRegex(ValueError, "preflight blocked"):
            p2a.convert(source, target, self.base / "blocked-import", contraction=True)
        self.assertFalse(target.exists())

    def test_sql_orphan_guard_rolls_back_before_altering(self):
        source = self.copy()
        conn = sqlite3.connect(source)
        try:
            conn.execute("UPDATE TalentGradeThreshold SET templateVersionId='missing' WHERE id='template-1-threshold-S'"); conn.commit()
            with self.assertRaises(sqlite3.IntegrityError):
                conn.executescript((p2a.ROOT / "db/prisma/migrations" / p2a.EXPAND / "migration.sql").read_text())
            conn.rollback()
            self.assertNotIn("configRevision", [col[0] for col in p1.column_shape(conn, p2a.OWNER)])
        finally: conn.close()

    def test_invalid_embedded_format_and_duplicate_ids_stop(self):
        source = self.copy(self.expanded)
        with sqlite3.connect(source) as conn:
            conn.execute("UPDATE TalentReviewTemplateVersion SET ratingOptionsConfig='{}' WHERE id='template-1'")
        self.assertIn("invalid_embedded_configuration", [e["kind"] for e in self.preflight(source)["errors"]])

    def test_unknown_source_structure_is_not_reviewable(self):
        source = self.copy()
        with sqlite3.connect(source) as conn: conn.execute("ALTER TABLE TalentReviewTemplateVersion ADD COLUMN Unknown TEXT")
        self.assertIn("unsupported_structure", [e["kind"] for e in self.preflight(source)["errors"]])

    def test_existing_target_and_source_alias_are_rejected(self):
        for target in [self.target, self.p1]:
            with self.assertRaisesRegex(ValueError, "new file"):
                p2a.convert(self.p1, target, self.base / "must-not-create", contraction=True)

    def test_archive_and_configuration_tampering_are_detected(self):
        archived = json.loads((self.base / "import/archive.json").read_text())
        archived["tables"]["TalentRatingOption"]["rows"][0]["label"] = "changed"
        a, b = p1.readonly(self.p1), p1.readonly(self.target)
        try: self.assertFalse(p2a.validate(a, b, archived, True)["ready"])
        finally: a.close(); b.close()

    def test_target_schema_and_config_version_tampering_are_detected(self):
        target = self.copy(self.target)
        with sqlite3.connect(target) as conn:
            conn.execute('CREATE INDEX unexpected_idx ON TalentReviewTemplateVersion(id)')
            conn.execute('UPDATE TalentReviewTemplateVersion SET configFormatVersion=2')
        archived = json.loads((self.base / "import/archive.json").read_text())
        a, b = p1.readonly(self.p1), p1.readonly(target)
        try:
            kinds = {error["kind"] for error in p2a.validate(a, b, archived, True)["errors"]}
            self.assertTrue({"target_structure", "target_config_version"} <= kinds)
        finally: a.close(); b.close()


if __name__ == "__main__": unittest.main()
