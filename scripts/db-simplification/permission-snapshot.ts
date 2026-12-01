/** Use only isolated copies: the application client applies WAL pragmas. */
import { realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { RoleType } from "@prisma/client";
import { prisma } from "../../src/server/db/prisma";
import { getAnnualGoalPlanPermissions, resolveAnnualGoalPermissionContext } from "../../src/server/organization/annual-goal-permissions";
import { getAnnualGoalsData } from "../../src/server/annual-goals/annual-goals-query";
import { getBusinessAssessmentPageData } from "../../src/server/talent/assessment-query";

async function main() {
  const output = process.argv[2];
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl?.startsWith("file:") || !output) {
    throw new Error("Explicit isolated DATABASE_URL and a new output file are required");
  }
  if (realpathSync(path.resolve(databaseUrl.slice(5))) === realpathSync("db/dev.db")) {
    throw new Error("Refusing probes on the default application database; create an isolated copy");
  }
  const nodes = await prisma.orgNode.findMany({ orderBy: { id: "asc" } });
  const users = await prisma.user.findMany({ select: { id: true, roleType: true, orgNodeId: true }, orderBy: { id: "asc" } });
  const roles: RoleType[] = ["ADMIN", "DEPARTMENT_MANAGER", "TEAM_LEADER", "MEMBER"];
  const subjects = [...users, ...[null, ...nodes.map((node) => node.id)].flatMap((orgNodeId) =>
    roles.map((roleType) => ({ id: "__p1_permission_probe__", roleType, orgNodeId })))];
  const years = [...new Set((await prisma.businessAssessmentCycle.findMany({ select: { year: true } })).map((cycle) => cycle.year))].sort();
  const snapshots = [];
  for (const subject of subjects) {
    const context = await resolveAnnualGoalPermissionContext(subject);
    snapshots.push({
      subject,
      capabilities: context.capabilities,
      coverage: Object.fromEntries((["departmentView", "departmentEdit", "teamView", "teamEdit", "progress"] as const).map((key) =>
        [key, { all: context[key].hasAllAccess, ids: [...context[key].orgNodeIds].sort() }])),
      plans: nodes.filter((node) => node.nodeType !== "ROOT").map((node) => ({
        nodeId: node.id,
        permissions: getAnnualGoalPlanPermissions(context, {
          ownerType: node.nodeType === "DEPARTMENT" ? "DEPARTMENT" : "TEAM", ownerOrgNodeId: node.id,
        }),
      })),
      ...(process.argv.includes("--pages") ? {
        annualGoals: await getAnnualGoalsData(subject),
        assessments: await Promise.all(years.map((selectedYear) =>
          getBusinessAssessmentPageData(subject, { selectedYear, selectedQuarter: 0 }))),
      } : {}),
    });
  }
  writeFileSync(output, JSON.stringify(snapshots), { flag: "wx", mode: 0o600 });
  console.info(`Permission subjects checked: ${snapshots.length}`);
}

main().finally(() => prisma.$disconnect()).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
