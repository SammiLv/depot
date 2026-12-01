-- P1 contraction: staged outside the default migration directory.
-- Prisma migrate diff output reviewed against source-v1 and existing history.
-- Use p1.py after preflight and persisted archive verification; never startup hooks.
PRAGMA foreign_keys=OFF;
BEGIN IMMEDIATE;
CREATE TEMP TABLE "_p1_no_legacy_reference" ("ok" INTEGER NOT NULL CHECK ("ok" = 1));
INSERT INTO "_p1_no_legacy_reference" SELECT CASE WHEN EXISTS (SELECT 1 FROM "BusinessAssessmentCycle" WHERE "ruleId" IS NOT NULL) THEN 0 ELSE 1 END;
DROP TABLE "_p1_no_legacy_reference";
DROP TABLE "RoleAnnualGoalPermission";
DROP TABLE "AnnualGoalPermission";
DROP TABLE "BusinessAssessmentPassingStandard";
DROP TABLE "BusinessAssessmentRuleSubject";
DROP TABLE "BusinessAssessmentRule";
CREATE TABLE "new_BusinessAssessmentCycle" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "year" INTEGER NOT NULL,
    "quarter" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "departmentOrgNodeId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "totalKpiScore" REAL NOT NULL DEFAULT 6,
    "initialPassPercent" REAL NOT NULL DEFAULT 100,
    "retestPassPercent" REAL NOT NULL DEFAULT 50,
    "finalFailPercent" REAL NOT NULL DEFAULT 0,
    "defaultScoringType" TEXT NOT NULL DEFAULT 'NUMERIC',
    "passingNumericScore" REAL NOT NULL DEFAULT 80,
    "requiredGradeCode" TEXT NOT NULL DEFAULT 'A',
    "passingStandardsJson" TEXT NOT NULL DEFAULT '[]',
    "assessmentStartDate" DATETIME,
    "assessmentEndDate" DATETIME,
    "createdById" TEXT NOT NULL,
    "confirmedById" TEXT,
    "confirmedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "deletedAt" DATETIME
);
INSERT INTO "new_BusinessAssessmentCycle" ("assessmentEndDate", "assessmentStartDate", "confirmedAt", "confirmedById", "createdAt", "createdById", "defaultScoringType", "deletedAt", "departmentOrgNodeId", "finalFailPercent", "id", "initialPassPercent", "name", "passingNumericScore", "passingStandardsJson", "quarter", "requiredGradeCode", "retestPassPercent", "status", "totalKpiScore", "updatedAt", "year") SELECT "assessmentEndDate", "assessmentStartDate", "confirmedAt", "confirmedById", "createdAt", "createdById", "defaultScoringType", "deletedAt", "departmentOrgNodeId", "finalFailPercent", "id", "initialPassPercent", "name", "passingNumericScore", "passingStandardsJson", "quarter", "requiredGradeCode", "retestPassPercent", "status", "totalKpiScore", "updatedAt", "year" FROM "BusinessAssessmentCycle";
DROP TABLE "BusinessAssessmentCycle";
ALTER TABLE "new_BusinessAssessmentCycle" RENAME TO "BusinessAssessmentCycle";
CREATE INDEX "BusinessAssessmentCycle_status_deletedAt_idx" ON "BusinessAssessmentCycle"("status", "deletedAt");
CREATE UNIQUE INDEX "BusinessAssessmentCycle_departmentOrgNodeId_year_quarter_key" ON "BusinessAssessmentCycle"("departmentOrgNodeId", "year", "quarter");
COMMIT;
PRAGMA foreign_keys=ON;
