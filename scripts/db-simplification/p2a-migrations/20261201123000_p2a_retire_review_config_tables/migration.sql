-- Execute through p2a.py only after an exact content comparison and archive.
BEGIN IMMEDIATE;
DROP TABLE "TalentRatingOption";
DROP TABLE "TalentGradeThreshold";
DROP TABLE "TalentNineBoxRule";
COMMIT;
