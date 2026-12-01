-- P2a expansion/backfill only. Legacy tables remain for a separate release.
-- Reviewed against Prisma migrate diff; quoted JSON defaults work across SQLite versions.
BEGIN IMMEDIATE;
CREATE TEMP TABLE "_p2a_no_orphans" ("ok" INTEGER NOT NULL CHECK ("ok" = 1));
INSERT INTO "_p2a_no_orphans" SELECT CASE WHEN EXISTS (SELECT 1 FROM "TalentRatingOption" c LEFT JOIN "TalentReviewTemplateVersion" t ON t.id=c.templateVersionId WHERE t.id IS NULL) THEN 0 ELSE 1 END;
INSERT INTO "_p2a_no_orphans" SELECT CASE WHEN EXISTS (SELECT 1 FROM "TalentGradeThreshold" c LEFT JOIN "TalentReviewTemplateVersion" t ON t.id=c.templateVersionId WHERE t.id IS NULL) THEN 0 ELSE 1 END;
INSERT INTO "_p2a_no_orphans" SELECT CASE WHEN EXISTS (SELECT 1 FROM "TalentNineBoxRule" c LEFT JOIN "TalentReviewTemplateVersion" t ON t.id=c.templateVersionId WHERE t.id IS NULL) THEN 0 ELSE 1 END;
ALTER TABLE "TalentReviewTemplateVersion" ADD COLUMN "ratingOptionsConfig" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "TalentReviewTemplateVersion" ADD COLUMN "gradeThresholdsConfig" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "TalentReviewTemplateVersion" ADD COLUMN "nineBoxRulesConfig" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "TalentReviewTemplateVersion" ADD COLUMN "configFormatVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "TalentReviewTemplateVersion" ADD COLUMN "configRevision" INTEGER NOT NULL DEFAULT 0;
UPDATE "TalentReviewTemplateVersion" AS t SET
  "ratingOptionsConfig" = (SELECT json_group_array(json(item)) FROM (SELECT json_object('id', c."id", 'code', c."code", 'label', c."label", 'numericScore', c."numericScore", 'sortOrder', c."sortOrder", 'createdAt', c."createdAt", 'updatedAt', c."updatedAt") AS item FROM "TalentRatingOption" c WHERE c.templateVersionId=t.id ORDER BY c.sortOrder,c.rowid)),
  "gradeThresholdsConfig" = (SELECT json_group_array(json(item)) FROM (SELECT json_object('id', c."id", 'gradeCode', c."gradeCode", 'label', c."label", 'minScore', c."minScore", 'maxScore', c."maxScore", 'sortOrder', c."sortOrder", 'createdAt', c."createdAt", 'updatedAt', c."updatedAt") AS item FROM "TalentGradeThreshold" c WHERE c.templateVersionId=t.id ORDER BY c.sortOrder,c.rowid)),
  "nineBoxRulesConfig" = (SELECT json_group_array(json(item)) FROM (SELECT json_object('id', c."id", 'code', c."code", 'label', c."label", 'potentialMin', c."potentialMin", 'potentialMax', c."potentialMax", 'performanceMin', c."performanceMin", 'performanceMax', c."performanceMax", 'colorToken', c."colorToken", 'sortOrder', c."sortOrder", 'createdAt', c."createdAt", 'updatedAt', c."updatedAt") AS item FROM "TalentNineBoxRule" c WHERE c.templateVersionId=t.id ORDER BY c.sortOrder,c.rowid));
DROP TABLE "_p2a_no_orphans";
COMMIT;
