-- 项目新增「规划状态」：PLANNING=规划中（仅目标规划页）、PLANNED=已规划（正式项目，含历史回填与直接新建）、CANCELLED=已取消
-- 存量行自动回填默认值 'PLANNED'，无需单独 backfill
ALTER TABLE "Project" ADD COLUMN "planningStatus" TEXT NOT NULL DEFAULT 'PLANNED';
CREATE INDEX "Project_planningStatus_idx" ON "Project"("planningStatus");
