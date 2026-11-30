"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/server/db/prisma";
import { PLANNING_STATUS_CANCELLED, PLANNING_STATUS_PLANNED, PLANNING_STATUS_PLANNING } from "@/server/quarterly-work/planning-status-constants";
import { requireCurrentUser } from "@/server/auth/current-user";
import { findNearestDepartmentOrgNodeId, getDescendantOrgNodeIds } from "@/server/organization/org-tree-utils";
import {
  canEditTerminalProjectWork,
  requireCanBackfillProjectRequirement,
  requireManageProductGoal,
  requireManageProductTask,
  requireManageProjectAndValueTracking,
} from "@/server/quarterly-work/permission";
import {
  emitProjectAssigned,
  emitProjectCompleted,
  emitProjectLaunched,
  emitProjectValueChanged,
  emitQuarterlyWorkAssigned,
  emitQuarterlyWorkCreated,
  emitQuarterlyWorkStatusChanged,
} from "@/server/notifications/quarterly-work-notifications";
import {
  TASK_RESULTS,
  type TaskResult,
} from "@/server/quarterly-work/task-result-constants";
import {
  OPERATION_LOG_ACTION_CREATE,
  OPERATION_LOG_ACTION_DELETE,
  OPERATION_LOG_ACTION_UPDATE,
  PROJECT_STATUS_LABELS,
  WORK_STATUS_LABELS,
  buildFieldChangeRemark,
  resolveUserNames,
  writeOperationLog,
} from "@/server/quarterly-work/operation-log";
import type { Prisma, ProjectStatus, WorkStatus } from "@prisma/client";
import {
  VALUE_JUDGEMENTS,
  VALUE_TRACK_STATUS_PENDING_OBSERVATION,
  VALUE_TRACK_STATUS_OBSERVING,
  VALUE_TRACK_STATUSES,
  type ValueJudgement,
  type ValueTrackStatus,
} from "@/server/quarterly-work/value-track-constants";
import {
  getValueTrackingTaskDates,
  toBusinessDate,
} from "@/server/quarterly-work/value-tracking-period";
import { calculateFirstVersionCompletion } from "@/server/quarterly-work/first-version-completion";
import { DEVELOPMENT_SOURCES, developmentSourceLabel } from "@/server/quarterly-work/development-source-constants";
import { recalcProjectWorkloadSnapshot } from "@/server/quarterly-work/value-tracking-snapshot";

type ScopeUser = Awaited<ReturnType<typeof requireCurrentUser>>;
const creatableStatuses: WorkStatus[] = ["NOT_STARTED", "IN_PROGRESS", "DELAYED_COMPLETED", "COMPLETED", "CLOSED"];
const manuallyEditableStatuses: WorkStatus[] = ["NOT_STARTED", "IN_PROGRESS", "COMPLETED", "CLOSED"];
const projectStatuses: ProjectStatus[] = ["NOT_STARTED", "IN_PROGRESS", "LAUNCHED", "COMPLETED", "CLOSED"];

/**
 * 项目状态流转矩阵：
 * - 未启动 → 任意其他状态；
 * - 进行中 → 不可回退未启动；
 * - 已上线 → 不可回退未启动/进行中；
 * - 已完成、已关闭 → 终态，不可再变更。
 */
const PROJECT_STATUS_TRANSITIONS: Record<ProjectStatus, ProjectStatus[]> = {
  NOT_STARTED: ["IN_PROGRESS", "LAUNCHED", "COMPLETED", "CLOSED"],
  IN_PROGRESS: ["LAUNCHED", "COMPLETED", "CLOSED"],
  LAUNCHED: ["COMPLETED", "CLOSED"],
  COMPLETED: [],
  CLOSED: [],
};

function formatBusinessDate(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function assertProjectStatusTransition(from: ProjectStatus, to: ProjectStatus, needsDevelopment: boolean) {
  if (from === to) return;
  if (!needsDevelopment && to === "LAUNCHED") {
    throw new Error("非开发项目没有「已上线」状态");
  }
  // 开发项目从「进行中」的下一步只能是「已上线」或「关闭」（关闭用于中途终止的场景）
  if (from === "IN_PROGRESS" && needsDevelopment && to !== "LAUNCHED" && to !== "CLOSED") {
    throw new Error("开发项目从「进行中」只能变更为「已上线」或「关闭」");
  }
  // 开发项目必须先上线（经过首版校验），不能从「未启动」直接「已完成」
  if (from === "NOT_STARTED" && needsDevelopment && to === "COMPLETED") {
    throw new Error("开发项目须先上线后才能标记为已完成");
  }
  if (!PROJECT_STATUS_TRANSITIONS[from].includes(to)) {
    throw new Error(
      `项目状态不能从『${PROJECT_STATUS_LABELS[from] ?? from}』变更为『${PROJECT_STATUS_LABELS[to] ?? to}』`,
    );
  }
}

/**
 * 开发项目完成前校验（handoff 方案 5.1）：needsDevelopment 项目首次变为 COMPLETED 时，
 * 项目下须至少一条计入统计的需开发需求（未删除、非关闭），且至少一条已填工作量，
 * 否则首版完成度无法计算。非开发项目不校验。
 */
async function assertDevProjectRequirementsBeforeCompletion(
  project: { id: string; status: ProjectStatus; needsDevelopment: boolean | null },
  nextStatus: ProjectStatus,
) {
  if (nextStatus !== "COMPLETED") return;
  if (project.status === "COMPLETED") return;
  if (project.needsDevelopment !== true) return;

  const requirements = await prisma.quarterlyWork.findMany({
    where: {
      projectId: project.id,
      deletedAt: null,
      needsDevelopment: true,
      status: { not: "CLOSED" },
    },
    select: { title: true, workloadPersonDay: true },
  });
  if (requirements.length === 0) {
    throw new Error("开发项目标记为已完成前，须登记至少一条需开发需求（含工作量）");
  }
  const missingWorkload = requirements.filter((row) => row.workloadPersonDay === null || row.workloadPersonDay === undefined);
  if (missingWorkload.length === requirements.length) {
    throw new Error(
      `开发项目标记为已完成前，需开发需求须至少一条填写工作量(人天)，否则首版完成度无法计算。缺工作量：${missingWorkload.map((row) => `「${row.title}」`).join("、")}`,
    );
  }
}

/** 开发项目标为已完成前，未完成需求必须先由用户完成或关闭，不能用项目完成时间回填。 */
async function assertDevProjectRequirementsSettledBeforeCompletion(
  projectId: string,
  nextStatus: ProjectStatus,
  needsDevelopment: boolean,
) {
  if (nextStatus !== "COMPLETED" || !needsDevelopment) return;
  const openRequirements = await prisma.quarterlyWork.findMany({
    where: {
      projectId,
      deletedAt: null,
      status: { in: ["NOT_STARTED", "IN_PROGRESS"] },
    },
    select: { title: true },
    orderBy: { title: "asc" },
    take: 9,
  });
  if (openRequirements.length === 0) return;
  const listed = openRequirements.slice(0, 8).map((row) => `「${row.title}」`).join("、");
  const suffix = openRequirements.length > 8 ? "等" : "";
  throw new Error(`请先完成或关闭需求后再将项目标记为已完成：${listed}${suffix}`);
}

/** 新建项目还没有需求，不能直接标为已上线。单独函数抛错，避免收窄后续 status 类型。 */
function assertProjectNotCreatedAsLaunched(status: ProjectStatus) {
  if (status === "LAUNCHED") {
    throw new Error("项目保存为已上线前，须至少有一条已完成的需求");
  }
}

/** 保存为已上线时，至少要有一条已完成（含延期完成）的需求。关闭的需求不算。 */
async function assertLaunchedProjectHasCompletedRequirement(projectId: string, nextStatus: ProjectStatus) {
  if (nextStatus !== "LAUNCHED") return;
  const completedCount = await prisma.quarterlyWork.count({
    where: {
      projectId,
      deletedAt: null,
      status: { in: ["COMPLETED", "DELAYED_COMPLETED"] },
    },
  });
  if (completedCount === 0) {
    throw new Error("项目保存为已上线前，须至少有一条已完成的需求");
  }
}

function revalidateQuarterlyWork() {
  revalidatePath("/quarterly-work");
  revalidatePath("/goal-planning");
  revalidatePath("/dashboard");
}

function requiredString(value: FormDataEntryValue | null, fieldName: string) {
  const text = (value as string | null)?.trim();
  if (!text) throw new Error(`${fieldName}为必填项`);
  return text;
}

function parseOptionalFloat(value: FormDataEntryValue | null) {
  const text = (value as string | null)?.trim();
  if (!text) return null;
  const parsed = Number.parseFloat(text);
  if (!Number.isFinite(parsed)) {
    throw new Error("工作量格式不正确");
  }
  return Math.round(parsed * 10) / 10;
}

function startOfToday(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
}

function parseDateTimeInput(value: FormDataEntryValue | null): Date | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    const [, year, month, day] = dateOnlyMatch;
    const date = new Date(Number(year), Number(month) - 1, Number(day), 0, 0, 0, 0);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const localMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (localMatch) {
    const [, year, month, day] = localMatch;
    const date = new Date(Number(year), Number(month) - 1, Number(day), 0, 0, 0, 0);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseLaunchedAtInput(value: FormDataEntryValue | null): Date | null {
  return parseDateTimeInput(value);
}

function parseOptionalId(value: FormDataEntryValue | null) {
  const text = (value as string | null)?.trim();
  return text || null;
}

function parseRequiredBoolean(value: FormDataEntryValue | null, fieldName: string) {
  const text = (value as string | null)?.trim();
  if (text === "true") return true;
  if (text === "false") return false;
  throw new Error(`${fieldName}为必填项`);
}

/** 开发方：仅开发需求必填；非开发需求一律清空 */
function parseDevelopmentSource(value: FormDataEntryValue | null, needsDevelopment: boolean) {
  const text = (value as string | null)?.trim();
  if (!needsDevelopment) return null;
  if (!text || !(DEVELOPMENT_SOURCES as readonly string[]).includes(text)) {
    throw new Error("开发需求请选择开发方（内部自研/外部开发）");
  }
  return text;
}

function parseRequiredProductGoalIds(formData: FormData) {
  const ids = [...new Set(
    formData.getAll("productGoalIds")
      .map((value) => String(value).trim())
      .filter(Boolean),
  )];
  if (!ids.length) throw new Error("产品目标为必填项，请至少选择一个");
  return ids;
}

async function validateProductGoalIds(
  productGoalIds: string[],
  scopeWhere: ReturnType<typeof getProjectManagementScopeWhere>,
) {
  const goals = await prisma.productGoal.findMany({
    where: {
      id: { in: productGoalIds },
      ...scopeWhere,
    },
    select: { id: true },
  });
  if (goals.length !== productGoalIds.length) {
    throw new Error("产品目标不存在或无权限选择");
  }
}

async function replaceProjectProductGoals(
  tx: Pick<typeof prisma, "projectProductGoal">,
  projectId: string,
  productGoalIds: string[],
) {
  await tx.projectProductGoal.deleteMany({ where: { projectId } });
  await tx.projectProductGoal.createMany({
    data: productGoalIds.map((productGoalId, index) => ({
      projectId,
      productGoalId,
      sortOrder: (index + 1) * 10,
    })),
  });
}

type ProjectWorkloadDb = Pick<typeof prisma, "quarterlyWork" | "project">;

function computeTaskWorkloadPersonDay(tasks: Array<{ workloadPersonDay: number | null }>): number | null {
  if (tasks.length === 0) return null;
  const sum = tasks.reduce((total, task) => total + (task.workloadPersonDay ?? 0), 0);
  return sum > 0 ? Math.round(sum * 10) / 10 : null;
}

async function countProjectTasks(projectId: string, tx: ProjectWorkloadDb = prisma) {
  return tx.quarterlyWork.count({ where: { projectId, deletedAt: null } });
}

async function getProjectTaskWorkloadSum(projectId: string, tx: ProjectWorkloadDb = prisma) {
  const tasks = await tx.quarterlyWork.findMany({
    where: { projectId, deletedAt: null },
    select: { workloadPersonDay: true },
  });
  return computeTaskWorkloadPersonDay(tasks);
}

async function syncProjectWorkloadFromTasks(projectId: string, tx: ProjectWorkloadDb = prisma) {
  const tasks = await tx.quarterlyWork.findMany({
    where: { projectId, deletedAt: null },
    select: { workloadPersonDay: true },
  });
  if (tasks.length === 0) return null;
  const workloadPersonDay = computeTaskWorkloadPersonDay(tasks);
  await tx.project.update({
    where: { id: projectId },
    data: { workloadPersonDay },
  });
  return workloadPersonDay;
}

function parseRequiredYear(value: FormDataEntryValue | null, fieldName: string) {
  const text = (value as string | null)?.trim();
  if (!text) throw new Error(`${fieldName}为必填项`);
  if (!/^\d{4}$/.test(text)) throw new Error(`${fieldName}格式不正确`);
  return Number(text);
}

// 需求周期：YYYY-MM-DD → 本地零点（开始）/ 当天 23:59:59.999（结束，视为包含当天）
function parsePeriodStartDate(value: FormDataEntryValue | null) {
  return parseDateTimeInput(value);
}

function parsePeriodEndDate(value: FormDataEntryValue | null) {
  const date = parseDateTimeInput(value);
  if (!date) return null;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

function formatWorkPeriodLabel(start: Date | null, end: Date | null) {
  if (start && end) {
    const startText = `${start.getMonth() + 1}月${start.getDate()}日`;
    const endText = `${end.getMonth() + 1}月${end.getDate()}日`;
    return startText === endText ? startText : `${startText}~${endText}`;
  }
  if (start) return `${start.getMonth() + 1}月${start.getDate()}日起`;
  if (end) return `${end.getMonth() + 1}月${end.getDate()}日前`;
  return null;
}

// 由周期日期推导归属年/季/月（startMonth/endMonth 仅作兼容冗余，逾期与展示一律以 startDate/endDate 为准）
function derivePeriodFields(start: Date, end: Date) {
  return {
    year: start.getFullYear(),
    quarter: Math.floor(start.getMonth() / 3) + 1,
    startMonth: start.getMonth() + 1,
    endMonth: end.getMonth() + 1,
    endYear: end.getFullYear(),
  };
}

function parseStatus(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || !creatableStatuses.includes(value as WorkStatus)) {
    throw new Error("状态不正确");
  }
  return value as WorkStatus;
}

function parseProjectStatus(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || !projectStatuses.includes(value as ProjectStatus)) {
    throw new Error("项目状态不正确");
  }
  return value as ProjectStatus;
}

function parseWorkId(value: FormDataEntryValue | null) {
  const workId = (value as string | null)?.trim();
  if (!workId) throw new Error("季度工作不存在");
  return workId;
}

function parseProjectId(value: FormDataEntryValue | null) {
  const projectId = (value as string | null)?.trim();
  return projectId || null;
}

function parseRequiredQuarter(value: FormDataEntryValue | null, fieldName: string) {
  const quarter = (value as string | null)?.trim();
  if (!quarter) throw new Error(`${fieldName}为必填项`);
  if (!/^\d{4}-Q[1-4]$/.test(quarter)) throw new Error(`${fieldName}格式不正确`);
  return quarter;
}

function assertQuarterRange(startQuarter: string, endQuarter: string) {
  const [startYear, startQ] = startQuarter.split("-Q");
  const [endYear, endQ] = endQuarter.split("-Q");
  const startValue = Number(startYear) * 10 + Number(startQ);
  const endValue = Number(endYear) * 10 + Number(endQ);
  if (startValue > endValue) {
    throw new Error("起始季度不能晚于结束季度");
  }
}

function assertEditableStatus(status: WorkStatus) {
  if (!manuallyEditableStatuses.includes(status)) {
    throw new Error("当前状态不允许手动变更");
  }
}

function resolveCompletedAtByStatus(
  status: WorkStatus,
  formValue: FormDataEntryValue | null,
  existingCompletedAt: Date | null = null,
) {
  if (status !== "COMPLETED") return null;
  const parsed = parseDateTimeInput(formValue);
  if (parsed) return parsed;
  if (existingCompletedAt) return existingCompletedAt;
  throw new Error("需求状态为已完成时，完成时间为必填项");
}

function resolveProjectCompletedAtByStatus(
  status: ProjectStatus,
  formValue: FormDataEntryValue | null,
  existingCompletedAt: Date | null = null,
) {
  if (status !== "COMPLETED") return null;
  const parsed = parseDateTimeInput(formValue);
  if (parsed) return parsed;
  if (existingCompletedAt) return existingCompletedAt;
  throw new Error("项目状态为已完成时，完成时间为必填项");
}

function getProjectCompletedAtByStatus(status: ProjectStatus) {
  return status === "COMPLETED" ? startOfToday() : null;
}

/** 项目首次变为已完成/关闭时，只改尚未完成的需求，已有完成时间保持不动。 */
async function cascadeTerminalStatusToOpenRequirements(
  tx: Prisma.TransactionClient,
  projectId: string,
  status: "COMPLETED" | "CLOSED",
  completedAt: Date | null,
) {
  await tx.quarterlyWork.updateMany({
    where: {
      projectId,
      deletedAt: null,
      status: { in: ["NOT_STARTED", "IN_PROGRESS"] },
    },
    data: {
      status,
      completedAt: status === "COMPLETED" ? completedAt : null,
    },
  });
}

function parseTaskResult(value: FormDataEntryValue | null, status: WorkStatus) {
  const text = (value as string | null)?.trim();
  // 需求结果为非必填（2026-11-25 调整）；填了则必须是合法值
  if (text && !(TASK_RESULTS as readonly string[]).includes(text)) {
    throw new Error("需求结果不是有效值");
  }
  void status;
  return text || null;
}

function parseExecutionSummary(value: FormDataEntryValue | null) {
  return (value as string | null)?.trim() || null;
}

function getProjectLaunchedAtByStatus(status: ProjectStatus, existingLaunchedAt: Date | null) {
  if (status === "LAUNCHED") return existingLaunchedAt ?? startOfToday();
  // 状态流转矩阵已禁止已上线后的回退；无论如何都保留上线时间作为首版完成度分界
  return existingLaunchedAt;
}

function getValueTrackInitForLaunchedStatus(status: ProjectStatus, previousStatus?: ProjectStatus | null) {
  if (status === "LAUNCHED" && previousStatus !== "LAUNCHED") {
    return {
      valueTrackStatus: VALUE_TRACK_STATUS_PENDING_OBSERVATION,
      valueJudgement: null,
    };
  }
  return undefined;
}

type ValueTrackingTx = {
  quarterlyWork: {
    findMany: typeof prisma.quarterlyWork.findMany;
  };
  requirementValueTrack: {
    findMany: typeof prisma.requirementValueTrack.findMany;
    create: typeof prisma.requirementValueTrack.create;
  };
};

/** 上线前校验：至少有一条已完成的首版开发需求，且其均已填写工作量 */
async function assertFirstVersionWorkloadComplete(tx: ValueTrackingTx, projectId: string, launchedAt: Date) {
  const launchDay = toBusinessDate(launchedAt);
  const requirements = await tx.quarterlyWork.findMany({
    where: { projectId, deletedAt: null, needsDevelopment: true, status: { not: "CLOSED" } },
    select: { title: true, completedAt: true, workloadPersonDay: true },
  });
  const firstVersionCompleted = requirements.filter(
    (requirement) => requirement.completedAt && toBusinessDate(requirement.completedAt) <= launchDay,
  );
  if (firstVersionCompleted.length === 0) {
    throw new Error("开发项目上线前，至少需要一条已完成的开发需求（首版）");
  }
  const missing = firstVersionCompleted.filter(
    (requirement) => requirement.workloadPersonDay === null || requirement.workloadPersonDay === undefined,
  );
  if (missing.length > 0) {
    throw new Error(
      `上线前请先填写首版开发需求的工作量：${missing.map((requirement) => `「${requirement.title}」`).join("、")}`,
    );
  }
}

/** 项目首次上线时一次性预生成第 1、第 2 两条价值跟踪任务（幂等） */
async function initializeValueTrackingTasks(tx: ValueTrackingTx, projectId: string, launchedAt: Date) {
  const existing = await tx.requirementValueTrack.findMany({
    where: { projectId, deletedAt: null, trackingSequence: { in: [1, 2] } },
    select: { trackingSequence: true },
  });
  const existingSequences = new Set(existing.map((item) => item.trackingSequence));
  for (const sequence of [1, 2] as const) {
    if (existingSequences.has(sequence)) continue;
    const dates = getValueTrackingTaskDates(launchedAt, sequence);
    await tx.requirementValueTrack.create({
      data: {
        projectId,
        trackingSequence: sequence,
        periodStartAt: dates.periodStartAt,
        checkpointAt: dates.checkpointAt,
        deadlineAt: dates.deadlineAt,
      },
    });
  }
}

/** 项目首次进入已上线：校验工作量完整性、预生成两条跟踪任务 */
async function handleProjectFirstLaunch(tx: ValueTrackingTx, params: { projectId: string; previousStatus: ProjectStatus | null; status: ProjectStatus; launchedAt: Date | null }) {
  if (params.status !== "LAUNCHED" || params.previousStatus === "LAUNCHED") return;
  if (!params.launchedAt) throw new Error("项目状态为已上线时，上线时间为必填项");
  await assertFirstVersionWorkloadComplete(tx, params.projectId, params.launchedAt);
  await initializeValueTrackingTasks(tx, params.projectId, params.launchedAt);
}

function parseValueTrackStatus(value: FormDataEntryValue | null, fallback?: ValueTrackStatus) {
  const text = (value as string | null)?.trim() || fallback;
  if (!text || !(VALUE_TRACK_STATUSES as readonly string[]).includes(text)) {
    throw new Error("价值跟踪状态不正确");
  }
  return text as ValueTrackStatus;
}

function parseValueJudgement(value: FormDataEntryValue | null, status: ValueTrackStatus) {
  const text = (value as string | null)?.trim() || null;
  if (status === VALUE_TRACK_STATUS_PENDING_OBSERVATION) {
    return null;
  }
  // 价值判断非必填：未填写则清空（允许显式重置为空）
  if (text === null) {
    return null;
  }
  if (!(VALUE_JUDGEMENTS as readonly string[]).includes(text)) {
    throw new Error("价值判断取值无效");
  }
  return text as ValueJudgement;
}

function getProjectManagementScopeWhere(currentUser: ScopeUser, departmentOrgNodeId: string | null, scopedOrgNodeIds: string[] | null) {
  if (currentUser.roleType === "ADMIN") {
    return { deletedAt: null };
  }

  if (departmentOrgNodeId) {
    return { orgNodeId: { in: scopedOrgNodeIds ?? [departmentOrgNodeId] }, deletedAt: null };
  }

  return { ownerId: currentUser.id, deletedAt: null };
}

async function getProjectManagementDepartmentScope(currentUser: ScopeUser) {
  if (currentUser.roleType === "ADMIN") {
    return { departmentOrgNodeId: null, scopedOrgNodeIds: null };
  }

  const departmentOrgNodeId = await findNearestDepartmentOrgNodeId(currentUser.orgNodeId ?? null);
  const scopedOrgNodeIds = departmentOrgNodeId
    ? await getDescendantOrgNodeIds(departmentOrgNodeId)
    : await getDescendantOrgNodeIds(currentUser.orgNodeId ?? null);

  return { departmentOrgNodeId, scopedOrgNodeIds };
}

async function assertDepartmentOrgNodeAccessible(
  currentUser: ScopeUser,
  departmentOrgNodeId: string,
) {
  const department = await prisma.orgNode.findFirst({
    where: { id: departmentOrgNodeId, nodeType: "DEPARTMENT" },
    select: { id: true },
  });
  if (!department) throw new Error("部门不存在");

  if (currentUser.roleType === "ADMIN") {
    return;
  }

  const { departmentOrgNodeId: userDepartmentOrgNodeId } = await getProjectManagementDepartmentScope(currentUser);
  if (userDepartmentOrgNodeId !== departmentOrgNodeId) {
    throw new Error("无权在该部门选择负责人");
  }
}

async function findEditableOwner(
  currentUser: ScopeUser,
  ownerId: string,
  departmentOrgNodeId: string,
) {
  await assertDepartmentOrgNodeAccessible(currentUser, departmentOrgNodeId);
  const scopedOrgNodeIds = await getDescendantOrgNodeIds(departmentOrgNodeId);
  const owner = await prisma.user.findFirst({
    where: {
      id: ownerId,
      isActive: true,
      deletedAt: null,
      orgNodeId: { in: scopedOrgNodeIds },
    },
    select: { id: true, orgNodeId: true },
  });

  if (!owner) throw new Error("负责人不在当前部门范围内");
  return owner;
}

function parseDepartmentOrgNodeId(value: FormDataEntryValue | null) {
  const departmentOrgNodeId = String(value ?? "").trim();
  if (!departmentOrgNodeId) throw new Error("部门范围无效");
  return departmentOrgNodeId;
}

async function findEditableProject(currentUser: ScopeUser, projectId: string, options?: { allowTerminal?: boolean }) {
  const { departmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);
  const project = await prisma.project.findFirst({
    where: {
      id: projectId,
      ...getProjectManagementScopeWhere(currentUser, departmentOrgNodeId, scopedOrgNodeIds),
    },
    select: {
      id: true,
      status: true,
      planningStatus: true,
    },
  });

  if (!project) throw new Error("项目不存在或无权限编辑");
  // 规划行（规划中/已取消）不可挂需求，须先在目标规划页转项目
  if (project.planningStatus !== PLANNING_STATUS_PLANNED) {
    throw new Error("规划中的项目不可新增需求，请先在目标规划页将其转为项目");
  }
  if (!options?.allowTerminal && (project.status === "COMPLETED" || project.status === "CLOSED")) {
    throw new Error("已完成或已关闭的项目不能新增季度工作");
  }
  return project;
}

async function ensureProjectForWork(params: {
  currentUser: ScopeUser;
  projectId: string | null;
  title: string;
  description: string | null;
  expectedOutcome: string | null;
  owner: Awaited<ReturnType<typeof findEditableOwner>>;
  workStatus: WorkStatus;
  needsDevelopment: boolean;
  /** 持「项目需求编辑&删除」权限的更新路径放行终态项目（新建不开放） */
  allowTerminalProject?: boolean;
}) {
  if (params.projectId) {
    return findEditableProject(params.currentUser, params.projectId, { allowTerminal: params.allowTerminalProject });
  }

  const projectStatus: ProjectStatus = params.workStatus === "IN_PROGRESS" ? "IN_PROGRESS" : params.workStatus === "CLOSED" ? "CLOSED" : params.workStatus === "COMPLETED" ? "COMPLETED" : "NOT_STARTED";

  return prisma.project.create({
    data: {
      title: params.title,
      description: params.description,
      expectedOutcome: params.expectedOutcome,
      ownerId: params.owner.id,
      orgNodeId: params.owner.orgNodeId,
      status: projectStatus,
      needsDevelopment: params.needsDevelopment,
      createdById: params.currentUser.id,
      completedAt: getProjectCompletedAtByStatus(projectStatus),
      ...(projectStatus === "COMPLETED"
        ? { valueTrackStatus: VALUE_TRACK_STATUS_PENDING_OBSERVATION, valueJudgement: null }
        : {}),
    },
    select: { id: true, status: true },
  });
}

/** 未完成/未关闭的非开发项目下出现有效的需开发需求时，项目自动改为开发项目并记录项目操作日志 */
async function promoteProjectToDevelopmentForWork(params: {
  projectId: string;
  workTitle: string;
  workNeedsDevelopment: boolean;
  workStatus: WorkStatus;
  operatorId: string;
}) {
  if (!params.workNeedsDevelopment || params.workStatus === "CLOSED") return;
  const project = await prisma.project.findUnique({
    where: { id: params.projectId },
    select: { id: true, title: true, status: true, needsDevelopment: true },
  });
  if (!project || project.needsDevelopment === true) return;
  if (project.status === "COMPLETED" || project.status === "CLOSED") return;

  await prisma.project.update({
    where: { id: project.id },
    data: { needsDevelopment: true },
  });
  await writeOperationLog(prisma, {
    targetType: "PROJECT",
    targetId: project.id,
    targetTitle: project.title,
    action: OPERATION_LOG_ACTION_UPDATE,
    operatorId: params.operatorId,
    remark: `是否开发项目从『否』改为『是』（需求「${params.workTitle}」需要开发，自动调整）`,
  });
}

async function syncProjectStatusFromWork(projectId: string, status: WorkStatus) {
  if (status !== "IN_PROGRESS") return;

  // 只能把「未启动」推进为「进行中」，不得把已上线/已完成/已关闭的项目回退，也不得清空上线时间
  await prisma.project.updateMany({
    where: { id: projectId, status: "NOT_STARTED" },
    data: { status: "IN_PROGRESS" },
  });
}

export async function createQuarterlyWork(formData: FormData) {
  const { currentUser } = await requireManageProductTask();
  const title = requiredString(formData.get("title"), "工作标题");
  const ownerId = requiredString(formData.get("ownerId"), "负责人");
  const startDate = parsePeriodStartDate(formData.get("startDate"));
  const endDate = parsePeriodEndDate(formData.get("endDate"));
  if (!startDate || !endDate) {
    throw new Error("需求周期为必填项");
  }
  if (startDate.getTime() > endDate.getTime()) {
    throw new Error("开始时间不能晚于结束时间");
  }
  const period = derivePeriodFields(startDate, endDate);
  const status = parseStatus(formData.get("status"));
  const taskResult = parseTaskResult(formData.get("taskResult"), status);
  const executionSummary = parseExecutionSummary(formData.get("executionSummary"));
  if (status === "CLOSED" && !executionSummary) {
    throw new Error("关闭状态的需求必须填写关闭原因");
  }
  if (taskResult === "未达标" && !executionSummary) {
    throw new Error("需求结果为「未达标」时必须填写需求执行概述");
  }
  const taskDescription = (formData.get("taskDescription") as string | null)?.trim() || null;
  const workloadPersonDay = parseOptionalFloat(formData.get("workloadPersonDay"));
  const needsDevelopment = parseRequiredBoolean(formData.get("needsDevelopment"), "是否需要开发");
  const developmentSource = parseDevelopmentSource(formData.get("developmentSource"), needsDevelopment);
  const workloadRequiredForDevWork = needsDevelopment
    && (status === "COMPLETED" || status === "DELAYED_COMPLETED");
  if (workloadRequiredForDevWork && workloadPersonDay === null) {
    throw new Error("需要开发且已完成的需求请填写工作量(人天)");
  }
  if (status === "COMPLETED" && !parseDateTimeInput(formData.get("completedAt"))) {
    throw new Error("需求状态为已完成时，完成时间为必填项");
  }
  const description = (formData.get("description") as string | null)?.trim() || null;
  const expectedOutcome = (formData.get("expectedOutcome") as string | null)?.trim() || null;
  const projectId = parseProjectId(formData.get("projectId"));
  const departmentOrgNodeId = parseDepartmentOrgNodeId(formData.get("departmentOrgNodeId"));
  const year = period.year;
  const quarter = period.quarter;
  const owner = await findEditableOwner(currentUser, ownerId, departmentOrgNodeId);
  const project = await ensureProjectForWork({
    currentUser,
    projectId,
    title,
    description,
    expectedOutcome,
    owner,
    workStatus: status,
    needsDevelopment,
  });

  const work = await prisma.quarterlyWork.create({
    data: {
      projectId: project.id,
      year,
      quarter,
      startMonth: period.startMonth,
      endMonth: period.endMonth,
      startDate,
      endDate,
      title,
      description,
      taskDescription,
      expectedOutcome,
      status,
      taskResult,
      executionSummary,
      workloadPersonDay,
      needsDevelopment,
      developmentSource,
      ownerId: owner.id,
      orgNodeId: owner.orgNodeId,
      createdById: currentUser.id,
      completedAt: resolveCompletedAtByStatus(status, formData.get("completedAt")),
    },
    select: { id: true },
  });

  await syncProjectStatusFromWork(project.id, status);
  await promoteProjectToDevelopmentForWork({
    projectId: project.id,
    workTitle: title,
    workNeedsDevelopment: needsDevelopment,
    workStatus: status,
    operatorId: currentUser.id,
  });
  await syncProjectWorkloadFromTasks(project.id);
  await recalcProjectWorkloadSnapshot(project.id, undefined, { autoMarkNonDevelopment: false });
  await emitQuarterlyWorkAssigned(work.id);
  await emitQuarterlyWorkCreated(work.id, currentUser.id);

  await writeOperationLog(prisma, {
    targetType: "QUARTERLY_WORK",
    targetId: work.id,
    targetTitle: title,
    action: OPERATION_LOG_ACTION_CREATE,
    operatorId: currentUser.id,
    remark: `新增需求「${title}」`,
  });

  revalidateQuarterlyWork();
}

export async function updateQuarterlyWork(formData: FormData) {
  const { currentUser } = await requireManageProductTask();
  const workId = parseWorkId(formData.get("workId"));
  const title = requiredString(formData.get("title"), "工作标题");
  const ownerId = requiredString(formData.get("ownerId"), "负责人");
  const inputStartDate = parsePeriodStartDate(formData.get("startDate"));
  const inputEndDate = parsePeriodEndDate(formData.get("endDate"));
  const status = parseStatus(formData.get("status"));
  const taskResult = parseTaskResult(formData.get("taskResult"), status);
  const executionSummary = parseExecutionSummary(formData.get("executionSummary"));
  if (status === "CLOSED" && !executionSummary) {
    throw new Error("关闭状态的需求必须填写关闭原因");
  }
  if (taskResult === "未达标" && !executionSummary) {
    throw new Error("需求结果为「未达标」时必须填写需求执行概述");
  }
  const taskDescription = (formData.get("taskDescription") as string | null)?.trim() || null;
  const workloadPersonDay = parseOptionalFloat(formData.get("workloadPersonDay"));
  const needsDevelopment = parseRequiredBoolean(formData.get("needsDevelopment"), "是否需要开发");
  const developmentSource = parseDevelopmentSource(formData.get("developmentSource"), needsDevelopment);
  const workloadRequiredForDevWork = needsDevelopment
    && (status === "COMPLETED" || status === "DELAYED_COMPLETED");
  if (workloadRequiredForDevWork && workloadPersonDay === null) {
    throw new Error("需要开发且已完成的需求请填写工作量(人天)");
  }
  if (status === "COMPLETED" && !parseDateTimeInput(formData.get("completedAt"))) {
    throw new Error("需求状态为已完成时，完成时间为必填项");
  }
  const description = (formData.get("description") as string | null)?.trim() || null;
  const expectedOutcome = (formData.get("expectedOutcome") as string | null)?.trim() || null;
  const projectId = parseProjectId(formData.get("projectId"));
  const departmentOrgNodeId = parseDepartmentOrgNodeId(formData.get("departmentOrgNodeId"));
  const { departmentOrgNodeId: scopeDepartmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);

  const existingWork = await prisma.quarterlyWork.findFirst({
    where: {
      id: workId,
      ...getProjectManagementScopeWhere(currentUser, scopeDepartmentOrgNodeId, scopedOrgNodeIds),
    },
    select: {
      id: true,
      status: true,
      projectId: true,
      startMonth: true,
      endMonth: true,
      startDate: true,
      endDate: true,
      year: true,
      ownerId: true,
      completedAt: true,
      title: true,
      description: true,
      taskDescription: true,
      taskResult: true,
      executionSummary: true,
      workloadPersonDay: true,
      needsDevelopment: true,
      developmentSource: true,
    },
  });

  if (!existingWork) throw new Error("季度工作不存在或无权限编辑");

  // 已终态需求编辑需「项目需求编辑&删除」数据修正权限；延期完成不在状态矩阵手动编辑范围内，维持硬限制
  if (existingWork.status === "COMPLETED" || existingWork.status === "CLOSED") {
    if (!(await canEditTerminalProjectWork(currentUser))) {
      throw new Error("已完成或已关闭的需求不能编辑");
    }
  } else if (existingWork.status === "DELAYED_COMPLETED") {
    throw new Error("延期完成的需求不能编辑");
  }

  assertEditableStatus(existingWork.status);
  assertEditableStatus(status);

  const owner = await findEditableOwner(currentUser, ownerId, departmentOrgNodeId);
  const project = await ensureProjectForWork({
    currentUser,
    projectId: projectId ?? existingWork.projectId,
    title,
    description,
    expectedOutcome,
    owner,
    workStatus: status,
    needsDevelopment,
    allowTerminalProject: await canEditTerminalProjectWork(currentUser),
  });
  // 周期：优先用表单日期；未传则沿用已有日期；老数据再退到 年+月份 推导
  const fallbackStart = existingWork.startDate
    ?? (existingWork.startMonth ? new Date(existingWork.year, existingWork.startMonth - 1, 1) : startOfToday());
  const fallbackEnd = existingWork.endDate
    ?? (existingWork.endMonth
      ? new Date(existingWork.year, existingWork.endMonth, 0, 23, 59, 59, 999)
      : new Date(fallbackStart.getFullYear(), fallbackStart.getMonth(), fallbackStart.getDate(), 23, 59, 59, 999));
  const startDate = inputStartDate ?? fallbackStart;
  const endDate = inputEndDate ?? fallbackEnd;
  if (startDate.getTime() > endDate.getTime()) {
    throw new Error("开始时间不能晚于结束时间");
  }
  const period = derivePeriodFields(startDate, endDate);
  const quarter = period.quarter;
  const previousProjectId = existingWork.projectId;

  await prisma.quarterlyWork.update({
    where: { id: workId },
    data: {
      projectId: project.id,
      title,
      description,
      taskDescription,
      expectedOutcome,
      startMonth: period.startMonth,
      endMonth: period.endMonth,
      startDate,
      endDate,
      year: period.year,
      quarter,
      status,
      taskResult,
      executionSummary,
      workloadPersonDay,
      needsDevelopment,
      developmentSource,
      ownerId: owner.id,
      orgNodeId: owner.orgNodeId,
      completedAt: resolveCompletedAtByStatus(status, formData.get("completedAt"), existingWork.completedAt),
    },
  });

  await syncProjectStatusFromWork(project.id, status);
  if (previousProjectId !== project.id) {
    await syncProjectStatusFromWork(previousProjectId, status);
  }
  await promoteProjectToDevelopmentForWork({
    projectId: project.id,
    workTitle: title,
    workNeedsDevelopment: needsDevelopment,
    workStatus: status,
    operatorId: currentUser.id,
  });
  // 仅当本次编辑让某项目失去一个开发需求时，才允许把该项目自动标记为非开发
  const wasActiveDevWork = existingWork.needsDevelopment === true && existingWork.status !== "CLOSED";
  const removedDevWorkFromProject = wasActiveDevWork && (!needsDevelopment || status === "CLOSED");
  await syncProjectWorkloadFromTasks(project.id);
  await recalcProjectWorkloadSnapshot(project.id, undefined, {
    autoMarkNonDevelopment: previousProjectId === project.id && removedDevWorkFromProject,
  });
  if (previousProjectId !== project.id) {
    await syncProjectWorkloadFromTasks(previousProjectId);
    await recalcProjectWorkloadSnapshot(previousProjectId, undefined, { autoMarkNonDevelopment: wasActiveDevWork });
  }

  const userNameById = await resolveUserNames([existingWork.ownerId, owner.id]);
  const projectTitles = await prisma.project.findMany({
    where: { id: { in: [...new Set([previousProjectId, project.id])] } },
    select: { id: true, title: true },
  });
  const projectTitleById = new Map(projectTitles.map((item) => [item.id, item.title]));
  const updateRemark = buildFieldChangeRemark([
    { label: "需求名称", previous: existingWork.title, next: title },
    { label: "所属项目", previous: projectTitleById.get(previousProjectId), next: projectTitleById.get(project.id) },
    { label: "负责人", previous: userNameById.get(existingWork.ownerId), next: userNameById.get(owner.id) },
    {
      label: "需求周期",
      previous: existingWork.startDate || existingWork.endDate
        ? formatWorkPeriodLabel(existingWork.startDate, existingWork.endDate)
        : (existingWork.startMonth ? `${existingWork.startMonth}月~${existingWork.endMonth ?? existingWork.startMonth}月` : null),
      next: formatWorkPeriodLabel(startDate, endDate),
    },
    { label: "需求目标", previous: existingWork.description, next: description },
    { label: "需求描述", previous: existingWork.taskDescription, next: taskDescription },
    { label: "需求状态", previous: WORK_STATUS_LABELS[existingWork.status], next: WORK_STATUS_LABELS[status] },
    { label: "需求结果", previous: existingWork.taskResult, next: taskResult },
    { label: "需求执行概况", previous: existingWork.executionSummary, next: executionSummary },
    { label: "工作量(人天)", previous: existingWork.workloadPersonDay, next: workloadPersonDay },
    {
      label: "是否需要开发",
      previous: existingWork.needsDevelopment === null ? null : (existingWork.needsDevelopment ? "是" : "否"),
      next: needsDevelopment ? "是" : "否",
    },
    ...(needsDevelopment
      ? [{
          label: "开发方",
          previous: developmentSourceLabel(existingWork.developmentSource),
          next: developmentSourceLabel(developmentSource),
        }]
      : []),
  ]);
  if (updateRemark) {
    await writeOperationLog(prisma, {
      targetType: "QUARTERLY_WORK",
      targetId: workId,
      targetTitle: title,
      action: OPERATION_LOG_ACTION_UPDATE,
      operatorId: currentUser.id,
      remark: updateRemark,
    });
  }

  if (existingWork.ownerId !== owner.id) {
    await emitQuarterlyWorkAssigned(workId);
  }
  if (existingWork.status !== status) {
    await emitQuarterlyWorkStatusChanged(workId, existingWork.status);
  }

  revalidateQuarterlyWork();
}

/**
 * 已终态开发项目的需求补录（存量数据修正，见 handoff 方案 2026-10-27）。
 * 与日常新增的差异：独立权限、仅开发项目+COMPLETED、固定需开发、绕过 findEditableProject 终态限制、
 * 不改变项目状态、isFinal 项目禁止、双份审计日志带「补录」标识。
 */
export async function backfillQuarterlyWork(formData: FormData) {
  const { currentUser } = await requireCanBackfillProjectRequirement();
  const projectId = requiredString(formData.get("projectId"), "所属项目");
  const title = requiredString(formData.get("title"), "需求名称");
  const ownerId = requiredString(formData.get("ownerId"), "负责人");
  const departmentOrgNodeId = parseDepartmentOrgNodeId(formData.get("departmentOrgNodeId"));
  const inputStartDate = parsePeriodStartDate(formData.get("startDate"));
  const inputEndDate = parsePeriodEndDate(formData.get("endDate"));
  const fallbackStart = startOfToday();
  const startDate = inputStartDate ?? fallbackStart;
  const endDate = inputEndDate
    ?? new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate(), 23, 59, 59, 999);
  if (startDate.getTime() > endDate.getTime()) {
    throw new Error("开始时间不能晚于结束时间");
  }
  const period = derivePeriodFields(startDate, endDate);
  // 补录固定语义：开发需求
  const needsDevelopment = true;
  const developmentSource = parseDevelopmentSource(formData.get("developmentSource"), needsDevelopment);
  const status = parseStatus(formData.get("status"));
  if (status !== "COMPLETED" && status !== "DELAYED_COMPLETED") {
    throw new Error("补录需求状态仅支持已完成或延期完成");
  }
  const workloadPersonDay = parseOptionalFloat(formData.get("workloadPersonDay"));
  if (workloadPersonDay === null) {
    throw new Error("补录需求必须填写工作量(人天)");
  }
  const completedAt = parseDateTimeInput(formData.get("completedAt"));
  if (!completedAt) {
    throw new Error("补录需求必须填写完成时间");
  }
  const taskResult = parseTaskResult(formData.get("taskResult"), status);
  const executionSummary = parseExecutionSummary(formData.get("executionSummary"));
  const taskDescription = (formData.get("taskDescription") as string | null)?.trim() || null;
  const description = (formData.get("description") as string | null)?.trim() || null;
  const expectedOutcome = (formData.get("expectedOutcome") as string | null)?.trim() || null;

  // 项目校验：保留数据范围校验，但绕过终态限制（补录专用路径）
  const { departmentOrgNodeId: scopeDepartmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);
  const project = await prisma.project.findFirst({
    where: {
      id: projectId,
      ...getProjectManagementScopeWhere(currentUser, scopeDepartmentOrgNodeId, scopedOrgNodeIds),
    },
    select: { id: true, title: true, status: true, needsDevelopment: true, expectedOutcome: true },
  });
  if (!project) throw new Error("项目不存在或无权限");
  if (project.needsDevelopment !== true) {
    throw new Error("非开发项目不提供需求补录");
  }
  if (project.status !== "COMPLETED") {
    throw new Error("仅已完成项目可补录需求");
  }
  const finalTrack = await prisma.requirementValueTrack.findFirst({
    where: { projectId: project.id, deletedAt: null, isFinal: true },
    select: { id: true },
  });
  if (finalTrack) {
    throw new Error("项目已完成最终价值确认，不可补录需求；如需更正走管理员数据修正");
  }

  const owner = await findEditableOwner(currentUser, ownerId, departmentOrgNodeId);

  const work = await prisma.quarterlyWork.create({
    data: {
      projectId: project.id,
      year: period.year,
      quarter: period.quarter,
      startMonth: period.startMonth,
      endMonth: period.endMonth,
      startDate,
      endDate,
      title,
      description,
      taskDescription,
      expectedOutcome,
      status,
      taskResult,
      executionSummary,
      workloadPersonDay,
      needsDevelopment,
      developmentSource,
      ownerId: owner.id,
      orgNodeId: owner.orgNodeId,
      createdById: currentUser.id,
      completedAt,
    },
    select: { id: true },
  });

  await recalcProjectWorkloadSnapshot(project.id, undefined, { autoMarkNonDevelopment: false });

  await writeOperationLog(prisma, {
    targetType: "QUARTERLY_WORK",
    targetId: work.id,
    targetTitle: title,
    action: OPERATION_LOG_ACTION_CREATE,
    operatorId: currentUser.id,
    remark: `补录需求「${title}」（所属项目「${project.title}」）`,
  });
  await writeOperationLog(prisma, {
    targetType: "PROJECT",
    targetId: project.id,
    targetTitle: project.title,
    action: OPERATION_LOG_ACTION_UPDATE,
    operatorId: currentUser.id,
    remark: `补录需求「${title}」`,
  });

  revalidateQuarterlyWork();
}

export async function updateProjectStatus(formData: FormData) {
  const { currentUser } = await requireManageProjectAndValueTracking();
  const projectId = requiredString(formData.get("projectId"), "项目");
  const status = parseProjectStatus(formData.get("status"));
  const { departmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);

  const project = await prisma.project.findFirst({
    where: {
      id: projectId,
      ...getProjectManagementScopeWhere(currentUser, departmentOrgNodeId, scopedOrgNodeIds),
    },
    select: { id: true, status: true, title: true, launchedAt: true, workloadPersonDay: true, needsDevelopment: true, planningStatus: true },
  });
  if (project && project.planningStatus !== PLANNING_STATUS_PLANNED) {
    throw new Error("该记录是规划，请在目标规划页操作");
  }

  if (!project) throw new Error("项目不存在或无权限编辑");

  assertProjectStatusTransition(project.status, status, project.needsDevelopment !== false);
  await assertDevProjectRequirementsBeforeCompletion(project, status);
  await assertDevProjectRequirementsSettledBeforeCompletion(project.id, status, project.needsDevelopment === true);
  await assertLaunchedProjectHasCompletedRequirement(project.id, status);

  const becameLaunched = status === "LAUNCHED" && project.status !== "LAUNCHED";
  const becameCompleted = status === "COMPLETED" && project.status !== "COMPLETED";
  const valueTrackInit = getValueTrackInitForLaunchedStatus(status, project.status);

  const taskCount = await countProjectTasks(project.id);
  const effectiveWorkloadPersonDay = taskCount > 0
    ? await syncProjectWorkloadFromTasks(project.id)
    : project.workloadPersonDay;
  if (becameLaunched && effectiveWorkloadPersonDay === null) {
    throw new Error("项目变更为已上线前，请先编辑项目填写工作量(人天)");
  }

  const nextLaunchedAt = getProjectLaunchedAtByStatus(status, project.launchedAt);
  const nextCompletedAt = getProjectCompletedAtByStatus(status);

  await prisma.$transaction(async (tx) => {
    await tx.project.update({
      where: { id: project.id },
      data: {
        status,
        launchedAt: nextLaunchedAt,
        completedAt: nextCompletedAt,
        ...(valueTrackInit ?? {}),
      },
    });

    await handleProjectFirstLaunch(tx, {
      projectId: project.id,
      previousStatus: project.status,
      status,
      launchedAt: nextLaunchedAt,
    });

    const cascadeOpenRequirements = (status === "CLOSED" || (status === "COMPLETED" && project.needsDevelopment !== true))
      && project.status !== status;
    if (cascadeOpenRequirements) {
      await cascadeTerminalStatusToOpenRequirements(tx, project.id, status === "CLOSED" ? "CLOSED" : "COMPLETED", nextCompletedAt);
    }
  });

  // 上线时间/状态变更后重算首版完成度快照
  await recalcProjectWorkloadSnapshot(project.id, undefined, { autoMarkNonDevelopment: false });

  if (becameLaunched) {
    await emitProjectLaunched(project.id);
  }
  if (becameCompleted) {
    await emitProjectCompleted(project.id);
  }

  if (project.status !== status) {
    const launchSuffix = becameLaunched && nextLaunchedAt
      ? `；上线时间：${formatBusinessDate(nextLaunchedAt)}，已生成第 1、第 2 两次价值跟踪任务`
      : "";
    await writeOperationLog(prisma, {
      targetType: "PROJECT",
      targetId: project.id,
      targetTitle: project.title,
      action: OPERATION_LOG_ACTION_UPDATE,
      operatorId: currentUser.id,
      remark: `项目状态从『${PROJECT_STATUS_LABELS[project.status] ?? project.status}』改为『${PROJECT_STATUS_LABELS[status] ?? status}』${launchSuffix}`,
    });
  }

  revalidateQuarterlyWork();
}

export async function createProject(formData: FormData) {
  const { currentUser } = await requireManageProjectAndValueTracking();
  const title = requiredString(formData.get("title"), "项目名称");
  const productGoalIds = parseRequiredProductGoalIds(formData);
  const ownerId = requiredString(formData.get("ownerId"), "负责人");
  const departmentOrgNodeId = parseDepartmentOrgNodeId(formData.get("departmentOrgNodeId"));
  const description = requiredString(formData.get("description"), "项目描述");
  const expectedOutcome = requiredString(formData.get("expectedOutcome"), "预期收益");
  const status = parseProjectStatus(formData.get("status") ?? "NOT_STARTED");
  const needsDevelopment = parseRequiredBoolean(formData.get("needsDevelopment"), "是否开发项目");
  if (status === "LAUNCHED" && !needsDevelopment) {
    throw new Error("非开发项目没有「已上线」状态");
  }
  const startQuarter = parseRequiredQuarter(formData.get("startQuarter"), "起始季度");
  const endQuarter = parseRequiredQuarter(formData.get("endQuarter"), "结束季度");
  assertQuarterRange(startQuarter, endQuarter);
  const workloadPersonDay = parseOptionalFloat(formData.get("workloadPersonDay"));
  if ((status === "LAUNCHED" || status === "COMPLETED") && workloadPersonDay === null) {
    throw new Error("项目状态为已上线或已完成时，工作量(人天)为必填项");
  }
  if (status === "LAUNCHED" && !parseLaunchedAtInput(formData.get("launchedAt"))) {
    throw new Error("项目状态为已上线时，上线时间为必填项");
  }
  assertProjectNotCreatedAsLaunched(status);
  if (status === "COMPLETED" && !parseDateTimeInput(formData.get("completedAt"))) {
    throw new Error("项目状态为已完成时，完成时间为必填项");
  }
  // 完成前校验：新建即已完成的项目没有需求可校验，开发项目须先以未完成状态创建、登记需求后再完成
  if (status === "COMPLETED" && needsDevelopment) {
    throw new Error("开发项目不能直接创建为已完成，请先登记至少一条需开发需求后再标记完成");
  }
  const closeReason = (formData.get("closeReason") as string | null)?.trim() || null;
  if (status === "CLOSED" && !closeReason) {
    throw new Error("关闭状态的项目必须填写关闭原因");
  }
  const owner = await findEditableOwner(currentUser, ownerId, departmentOrgNodeId);
  const { departmentOrgNodeId: scopeDepartmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);
  const scopeWhere = getProjectManagementScopeWhere(currentUser, scopeDepartmentOrgNodeId, scopedOrgNodeIds);
  await validateProductGoalIds(productGoalIds, scopeWhere);

  const created = await prisma.$transaction(async (tx) => {
    const project = await tx.project.create({
      data: {
        title,
        description,
        expectedOutcome,
        startQuarter,
        endQuarter,
        ownerId: owner.id,
        orgNodeId: owner.orgNodeId,
        status,
        needsDevelopment,
        workloadPersonDay,
        closeReason,
        createdById: currentUser.id,
        launchedAt: status === "LAUNCHED" ? parseLaunchedAtInput(formData.get("launchedAt")) : null,
        completedAt: resolveProjectCompletedAtByStatus(status, formData.get("completedAt")),
        ...(status === "LAUNCHED"
          ? { valueTrackStatus: VALUE_TRACK_STATUS_PENDING_OBSERVATION, valueJudgement: null }
          : {}),
      },
    });
    await replaceProjectProductGoals(tx, project.id, productGoalIds);
    await handleProjectFirstLaunch(tx, {
      projectId: project.id,
      previousStatus: null,
      status,
      launchedAt: project.launchedAt,
    });
    return project;
  });

  await recalcProjectWorkloadSnapshot(created.id, undefined, { autoMarkNonDevelopment: false });
  await emitProjectAssigned(created.id);
  if (created.status === "LAUNCHED") {
    await emitProjectLaunched(created.id);
  }
  if (created.status === "COMPLETED") {
    await emitProjectCompleted(created.id);
  }

  await writeOperationLog(prisma, {
    targetType: "PROJECT",
    targetId: created.id,
    targetTitle: title,
    action: OPERATION_LOG_ACTION_CREATE,
    operatorId: currentUser.id,
    remark: `新增项目「${title}」${created.status === "LAUNCHED" && created.launchedAt ? `；上线时间：${formatBusinessDate(created.launchedAt)}，已生成第 1、第 2 两次价值跟踪任务` : ""}`,
  });

  revalidateQuarterlyWork();
}

export async function createProductGoal(formData: FormData) {
  const { currentUser } = await requireManageProductGoal();
  const title = requiredString(formData.get("title"), "产品目标名称");
  const ownerId = requiredString(formData.get("ownerId"), "负责人");
  const departmentOrgNodeId = parseDepartmentOrgNodeId(formData.get("departmentOrgNodeId"));
  const year = parseRequiredYear(formData.get("year"), "年份");
  const description = requiredString(formData.get("description"), "产品目标描述");
  const expectedOutcome = requiredString(formData.get("expectedOutcome"), "预期收益");
  const status = parseProjectStatus(formData.get("status") ?? "NOT_STARTED");
  const owner = await findEditableOwner(currentUser, ownerId, departmentOrgNodeId);

  const createdGoal = await prisma.productGoal.create({
    data: {
      title,
      year,
      description,
      expectedOutcome,
      ownerId: owner.id,
      orgNodeId: owner.orgNodeId,
      status,
      createdById: currentUser.id,
      completedAt: getProjectCompletedAtByStatus(status),
    },
    select: { id: true },
  });

  await writeOperationLog(prisma, {
    targetType: "PRODUCT_GOAL",
    targetId: createdGoal.id,
    targetTitle: title,
    action: OPERATION_LOG_ACTION_CREATE,
    operatorId: currentUser.id,
    remark: `新增产品目标「${title}」`,
  });

  revalidateQuarterlyWork();
}

export async function updateProductGoal(formData: FormData) {
  const { currentUser } = await requireManageProductGoal();
  const productGoalId = requiredString(formData.get("productGoalId"), "产品目标");
  const title = requiredString(formData.get("title"), "产品目标名称");
  const ownerId = requiredString(formData.get("ownerId"), "负责人");
  const departmentOrgNodeId = parseDepartmentOrgNodeId(formData.get("departmentOrgNodeId"));
  const year = parseRequiredYear(formData.get("year"), "年份");
  const description = requiredString(formData.get("description"), "产品目标描述");
  const expectedOutcome = requiredString(formData.get("expectedOutcome"), "预期收益");
  const status = parseProjectStatus(formData.get("status"));
  const { departmentOrgNodeId: scopeDepartmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);

  const productGoal = await prisma.productGoal.findFirst({
    where: {
      id: productGoalId,
      ...getProjectManagementScopeWhere(currentUser, scopeDepartmentOrgNodeId, scopedOrgNodeIds),
    },
    select: { id: true, title: true, year: true, description: true, expectedOutcome: true, ownerId: true, status: true },
  });
  if (!productGoal) throw new Error("产品目标不存在或无权限编辑");

  const owner = await findEditableOwner(currentUser, ownerId, departmentOrgNodeId);

  await prisma.productGoal.update({
    where: { id: productGoal.id },
    data: {
      title,
      year,
      description,
      expectedOutcome,
      ownerId: owner.id,
      orgNodeId: owner.orgNodeId,
      status,
      completedAt: getProjectCompletedAtByStatus(status),
    },
  });

  const goalOwnerNameById = await resolveUserNames([productGoal.ownerId, owner.id]);
  const goalUpdateRemark = buildFieldChangeRemark([
    { label: "产品目标名称", previous: productGoal.title, next: title },
    { label: "年份", previous: productGoal.year, next: year },
    { label: "负责人", previous: goalOwnerNameById.get(productGoal.ownerId), next: goalOwnerNameById.get(owner.id) },
    { label: "产品目标描述", previous: productGoal.description, next: description },
    { label: "预期收益", previous: productGoal.expectedOutcome, next: expectedOutcome },
    { label: "产品目标状态", previous: PROJECT_STATUS_LABELS[productGoal.status], next: PROJECT_STATUS_LABELS[status] },
  ]);
  if (goalUpdateRemark) {
    await writeOperationLog(prisma, {
      targetType: "PRODUCT_GOAL",
      targetId: productGoal.id,
      targetTitle: title,
      action: OPERATION_LOG_ACTION_UPDATE,
      operatorId: currentUser.id,
      remark: goalUpdateRemark,
    });
  }

  revalidateQuarterlyWork();
}

function parseOptionalValueJudgement(value: FormDataEntryValue | null): ValueJudgement | null {
  const text = (value as string | null)?.trim() || null;
  if (text && !(VALUE_JUDGEMENTS as readonly string[]).includes(text)) {
    throw new Error("价值判断不正确");
  }
  return text as ValueJudgement | null;
}

/**
 * 新增价值跟踪快照（手工记录）。
 *
 * 不限于预生成的两次检查任务，可自由新增；
 * 每次新增按当前需求实况自动计算首版/迭代/总工作量与首版完成度快照（不可手工编辑）。
 */
export async function createValueTrack(formData: FormData) {
  const { currentUser } = await requireManageProjectAndValueTracking();
  const projectId = requiredString(formData.get("projectId"), "项目");
  const actualValue = (formData.get("actualValue") as string | null)?.trim() || null;
  const otherCost = (formData.get("otherCost") as string | null)?.trim() || null;
  const valueJudgement = parseOptionalValueJudgement(formData.get("valueJudgement"));
  const trackingResult = (formData.get("trackingResult") as string | null)?.trim() || null;
  const followUpOptimization = (formData.get("followUpOptimization") as string | null)?.trim() || null;
  // 与编辑弹窗同一套逻辑：实际收益、价值判断必填
  if (!actualValue) throw new Error("实际收益为必填项");
  if (!valueJudgement) throw new Error("价值判断为必填项");
  const { departmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);

  const project = await prisma.project.findFirst({
    where: {
      id: projectId,
      // 开发项目创建即进入价值跟踪；或项目已有上线时间
      AND: [
        getProjectManagementScopeWhere(currentUser, departmentOrgNodeId, scopedOrgNodeIds),
        { OR: [{ launchedAt: { not: null } }, { needsDevelopment: true }] },
      ],
    },
    select: { id: true, title: true, launchedAt: true, valueJudgement: true, valueTrackStatus: true, actualValue: true, otherCost: true },
  });

  if (!project) throw new Error("项目不存在、非开发项目或无权限选择");

  // 每个项目最多两条价值跟踪记录
  const existingTrackCount = await prisma.requirementValueTrack.count({
    where: { projectId: project.id, deletedAt: null },
  });
  if (existingTrackCount >= 2) {
    throw new Error("该项目已有两条价值跟踪记录，不能继续新增");
  }

  // 跟踪周期必选：第 1/2 次跟踪按该周期检查点统计快照；同一周期已有记录则不可重复创建
  const trackingSequenceInput = (formData.get("trackingSequence") as string | null)?.trim();
  const trackingSequence = trackingSequenceInput === "1" ? 1 : trackingSequenceInput === "2" ? 2 : null;
  if (trackingSequence === null) throw new Error("请选择跟踪周期");
  const duplicateSequence = await prisma.requirementValueTrack.findFirst({
    where: { projectId: project.id, deletedAt: null, trackingSequence },
    select: { id: true },
  });
  if (duplicateSequence) throw new Error(`第 ${trackingSequence} 次跟踪已存在记录，不能重复创建`);
  const taskDates = trackingSequence && project.launchedAt ? getValueTrackingTaskDates(project.launchedAt, trackingSequence) : null;

  // 快照统计截止：补录历史周期按该周期检查点，手动快照按当前实况
  const requirements = await prisma.quarterlyWork.findMany({
    where: { projectId: project.id },
    select: { title: true, needsDevelopment: true, workloadPersonDay: true, completedAt: true, status: true, deletedAt: true },
  });
  const snapshot = calculateFirstVersionCompletion(project.launchedAt, requirements, taskDates?.checkpointAt ?? new Date());
  const now = new Date();
  // 保存即完成该条记录的填报；项目跟踪状态进入观测中
  const nextValueTrackStatus = VALUE_TRACK_STATUS_OBSERVING;

  await prisma.$transaction(async (tx) => {
    await tx.project.update({
      where: { id: project.id },
      data: {
        actualValue,
        otherCost,
        valueJudgement,
        valueTrackStatus: nextValueTrackStatus,
      },
    });

    await tx.requirementValueTrack.create({
      data: {
        projectId: project.id,
        trackingResult,
        followUpOptimization,
        trackedAt: now,
        completedAt: now,
        completedById: currentUser.id,
        trackingSequence,
        periodStartAt: taskDates?.periodStartAt ?? null,
        checkpointAt: taskDates?.checkpointAt ?? null,
        deadlineAt: taskDates?.deadlineAt ?? null,
        valueJudgement,
        actualValue,
        otherCost,
        firstVersionWorkloadPersonDay: snapshot.firstVersionWorkloadPersonDay,
        postLaunchIterationWorkloadPersonDay: snapshot.postLaunchIterationWorkloadPersonDay,
        totalWorkloadPersonDay: snapshot.totalWorkloadPersonDay,
        firstVersionCompletionPercent: snapshot.firstVersionCompletionPercent,
        workloadComplete: snapshot.workloadComplete,
      },
    });
  });

  await emitProjectValueChanged(project.id, {
    valueJudgement: project.valueJudgement,
    valueTrackStatus: project.valueTrackStatus,
  });

  const createTrackRemark = [
    "新增价值跟踪记录",
    buildFieldChangeRemark([
      { label: "实际收益", previous: project.actualValue, next: actualValue },
      { label: "其他成本", previous: project.otherCost, next: otherCost },
      { label: "跟踪状态", previous: project.valueTrackStatus, next: nextValueTrackStatus },
      { label: "价值判断", previous: project.valueJudgement, next: valueJudgement },
    ]),
  ].filter(Boolean).join("：");
  await writeOperationLog(prisma, {
    targetType: "PROJECT",
    targetId: project.id,
    targetTitle: project.title,
    action: OPERATION_LOG_ACTION_UPDATE,
    operatorId: currentUser.id,
    remark: createTrackRemark,
  });

  revalidateQuarterlyWork();
  revalidatePath("/value-tracking");
}

/**
 * 填报价值跟踪任务（新模型）。
 *
 * 跟踪任务在项目首次上线时已预生成（第 1、第 2 两条），填报只允许更新既有任务：
 * - 项目必须有有效上线时间，不限制项目当前状态（已完成项目仍可跟踪）；
 * - 检查点前未到填写时间，禁止提交；截止后逾期仍允许补录；
 * - 第 1 次检查提交后项目进入「观测中」；第 2 次检查区分「保存（草稿）」与「完成跟踪（最终确认）」；
 * - 指标快照全部由服务端计算，不信任客户端提交；最终确认后冻结。
 */
export async function submitValueTrack(formData: FormData) {
  const { currentUser } = await requireManageProjectAndValueTracking();
  const trackId = requiredString(formData.get("trackId"), "价值跟踪任务");
  const trackingResult = (formData.get("trackingResult") as string | null)?.trim() || null;
  const followUpOptimization = (formData.get("followUpOptimization") as string | null)?.trim() || null;
  const actualValue = (formData.get("actualValue") as string | null)?.trim() || null;
  const otherCost = (formData.get("otherCost") as string | null)?.trim() || null;
  const valueJudgementInput = parseOptionalValueJudgement(formData.get("valueJudgement"));
  if (!actualValue) throw new Error("实际收益为必填项");
  if (!valueJudgementInput) throw new Error("价值判断为必填项");
  const { departmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);

  const scopedProjects = await prisma.project.findMany({
    where: getProjectManagementScopeWhere(currentUser, departmentOrgNodeId, scopedOrgNodeIds),
    select: { id: true },
  });
  const track = await prisma.requirementValueTrack.findFirst({
    where: { id: trackId, deletedAt: null, projectId: { in: scopedProjects.map((project) => project.id) } },
    select: {
      id: true,
      projectId: true,
      trackingSequence: true,
      checkpointAt: true,
      deadlineAt: true,
      completedAt: true,
      completedById: true,
      isFinal: true,
      trackingResult: true,
      firstVersionWorkloadPersonDay: true,
      postLaunchIterationWorkloadPersonDay: true,
      totalWorkloadPersonDay: true,
      firstVersionCompletionPercent: true,
    },
  });
  if (!track) throw new Error("价值跟踪任务不存在或无权限编辑");
  if (track.isFinal) throw new Error("该任务已完成最终确认，指标已冻结，不能再修改");

  const project = await prisma.project.findFirst({
    where: { id: track.projectId },
    select: {
      id: true,
      title: true,
      launchedAt: true,
      actualValue: true,
      otherCost: true,
      valueJudgement: true,
      valueTrackStatus: true,
    },
  });
  if (!project) throw new Error("项目不存在");
  if (!project.launchedAt) throw new Error("项目缺少上线时间，无法进行价值跟踪");
  if (track.trackingSequence !== 1 && track.trackingSequence !== 2) {
    throw new Error("该跟踪记录缺少检查点信息，请先由管理员处理历史数据");
  }
  const sequence = track.trackingSequence;

  // 检查点/截止日期只用于到期与逾期提醒，不拦截填报

  // 价值判断与实际收益已在入口统一必填校验

  const requirements = await prisma.quarterlyWork.findMany({
    where: { projectId: project.id },
    select: { title: true, needsDevelopment: true, workloadPersonDay: true, completedAt: true, status: true, deletedAt: true },
  });
  // 快照按填报时刻的需求实况重算（与项目表快照同源，写入后不可手工编辑）
  const snapshot = calculateFirstVersionCompletion(project.launchedAt, requirements, new Date());

  const now = new Date();
  const nextJudgement = valueJudgementInput ?? project.valueJudgement;
  // 保存即完成该条记录的填报；项目跟踪状态进入观测中（「已完成」由编辑项目价值手动维护）
  const nextValueTrackStatus = VALUE_TRACK_STATUS_OBSERVING;

  await prisma.$transaction(async (tx) => {
    await tx.requirementValueTrack.update({
      where: { id: track.id },
      data: {
        trackingResult,
        followUpOptimization,
        trackedAt: now,
        valueJudgement: nextJudgement,
        actualValue,
        otherCost,
        firstVersionWorkloadPersonDay: snapshot.firstVersionWorkloadPersonDay,
        postLaunchIterationWorkloadPersonDay: snapshot.postLaunchIterationWorkloadPersonDay,
        totalWorkloadPersonDay: snapshot.totalWorkloadPersonDay,
        firstVersionCompletionPercent: snapshot.firstVersionCompletionPercent,
        workloadComplete: snapshot.workloadComplete,
        completedAt: track.completedAt ?? now,
        completedById: track.completedById ?? currentUser.id,
      },
    });
    await tx.project.update({
      where: { id: project.id },
      data: {
        actualValue,
        otherCost,
        valueJudgement: nextJudgement,
        valueTrackStatus: nextValueTrackStatus,
      },
    });
  });

  await emitProjectValueChanged(project.id, {
    valueJudgement: project.valueJudgement,
    valueTrackStatus: project.valueTrackStatus,
  });

  const formatPercent = (value: number | null) => (value === null ? "数据不完整" : `${value.toFixed(1)}%`);
  const submitRemark = [
    `保存第 ${sequence} 次价值跟踪`,
    buildFieldChangeRemark([
      { label: "跟踪结果描述", previous: track.trackingResult, next: trackingResult },
      { label: "实际收益", previous: project.actualValue, next: actualValue },
      { label: "其他成本", previous: project.otherCost, next: otherCost },
      { label: "价值判断", previous: project.valueJudgement, next: nextJudgement },
      { label: "跟踪状态", previous: project.valueTrackStatus, next: nextValueTrackStatus },
      { label: "首版工作量(人天)", previous: track.firstVersionWorkloadPersonDay, next: snapshot.firstVersionWorkloadPersonDay },
      { label: "上线后迭代工作量(人天)", previous: track.postLaunchIterationWorkloadPersonDay, next: snapshot.postLaunchIterationWorkloadPersonDay },
      { label: "首版完成度", previous: formatPercent(track.firstVersionCompletionPercent), next: formatPercent(snapshot.firstVersionCompletionPercent) },
    ]),
  ].filter(Boolean).join("：");
  await writeOperationLog(prisma, {
    targetType: "PROJECT",
    targetId: project.id,
    targetTitle: project.title,
    action: OPERATION_LOG_ACTION_UPDATE,
    operatorId: currentUser.id,
    remark: submitRemark,
  });

  revalidateQuarterlyWork();
  revalidatePath("/value-tracking");
}

export async function updateProjectValue(formData: FormData) {
  const { currentUser } = await requireManageProjectAndValueTracking();
  const projectId = requiredString(formData.get("projectId"), "项目");
  // 首版/迭代/总工作量为服务端自动维护的快照，此入口不可编辑
  const otherCost = (formData.get("otherCost") as string | null)?.trim() || null;
  const actualValue = (formData.get("actualValue") as string | null)?.trim() || null;
  const valueTrackStatus = parseValueTrackStatus(formData.get("valueTrackStatus"));
  // 编辑项目价值弹窗不维护价值判断：未提交该字段时保留原值（判断值由价值跟踪填报/新增维护）
  const valueJudgementEntry = formData.get("valueJudgement");
  const valueJudgement = valueJudgementEntry === null
    ? undefined
    : parseValueJudgement(valueJudgementEntry, valueTrackStatus);
  const { departmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);

  const project = await prisma.project.findFirst({
    where: {
      id: projectId,
      // 开发项目（含未上线）或已上线项目均可维护价值信息
      AND: [
        getProjectManagementScopeWhere(currentUser, departmentOrgNodeId, scopedOrgNodeIds),
        { OR: [{ launchedAt: { not: null } }, { needsDevelopment: true }] },
      ],
    },
    select: {
      id: true,
      title: true,
      launchedAt: true,
      valueJudgement: true,
      valueTrackStatus: true,
      workloadPersonDay: true,
      firstVersionWorkloadPersonDay: true,
      postLaunchIterationWorkloadPersonDay: true,
      otherCost: true,
      actualValue: true,
    },
  });

  if (!project) throw new Error("项目不存在、非开发项目或无权限编辑");

  await prisma.project.update({
    where: { id: project.id },
    data: {
      otherCost,
      actualValue,
      valueTrackStatus,
      ...(valueJudgement !== undefined ? { valueJudgement } : {}),
    },
  });

  await emitProjectValueChanged(project.id, {
    valueJudgement: project.valueJudgement,
    valueTrackStatus: project.valueTrackStatus,
  });

  const valueUpdateRemark = buildFieldChangeRemark([
    { label: "其他成本", previous: project.otherCost, next: otherCost },
    { label: "实际收益", previous: project.actualValue, next: actualValue },
    { label: "跟踪状态", previous: project.valueTrackStatus, next: valueTrackStatus },
    { label: "价值判断", previous: project.valueJudgement, next: valueJudgement },
  ]);
  if (valueUpdateRemark) {
    await writeOperationLog(prisma, {
      targetType: "PROJECT",
      targetId: project.id,
      targetTitle: project.title,
      action: OPERATION_LOG_ACTION_UPDATE,
      operatorId: currentUser.id,
      remark: valueUpdateRemark,
    });
  }

  revalidateQuarterlyWork();
  revalidatePath("/value-tracking");
}

export async function deleteValueTrack(formData: FormData) {
  const { currentUser } = await requireManageProjectAndValueTracking();
  const trackId = requiredString(formData.get("trackId"), "价值跟踪");
  const { departmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);

  const track = await prisma.requirementValueTrack.findFirst({
    where: {
      id: trackId,
      deletedAt: null,
      projectId: {
        in: (await prisma.project.findMany({
          where: getProjectManagementScopeWhere(currentUser, departmentOrgNodeId, scopedOrgNodeIds),
          select: { id: true },
        })).map((project) => project.id),
      },
    },
    select: { id: true, projectId: true, trackingSequence: true, isFinal: true },
  });

  if (!track) throw new Error("价值跟踪不存在或无权限删除");
  if (track.isFinal) throw new Error("已完成最终确认的价值跟踪不可删除");
  // 第 1/2 次跟踪任务由服务端固定预生成，不允许删除
  if (track.trackingSequence === 1 || track.trackingSequence === 2) {
    throw new Error("固定生成的价值跟踪任务不可删除");
  }

  await prisma.requirementValueTrack.update({
    where: { id: track.id },
    data: { deletedAt: new Date() },
  });

  const trackProject = await prisma.project.findUnique({
    where: { id: track.projectId },
    select: { title: true },
  });
  await writeOperationLog(prisma, {
    targetType: "PROJECT",
    targetId: track.projectId,
    targetTitle: trackProject?.title ?? "",
    action: OPERATION_LOG_ACTION_UPDATE,
    operatorId: currentUser.id,
    remark: "删除价值跟踪记录",
  });

  revalidateQuarterlyWork();
  revalidatePath("/value-tracking");
}

export async function deleteQuarterlyWork(formData: FormData) {
  const { currentUser } = await requireManageProductTask();
  const workId = requiredString(formData.get("workId"), "需求");
  const { departmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);

  const work = await prisma.quarterlyWork.findFirst({
    where: {
      id: workId,
      ...getProjectManagementScopeWhere(currentUser, departmentOrgNodeId, scopedOrgNodeIds),
    },
    select: { id: true, title: true, projectId: true, status: true, needsDevelopment: true },
  });

  if (!work) throw new Error("需求不存在或无权限删除");
  // 已终态需求删除需「项目需求编辑&删除」数据修正权限（保留历史数据与统计口径）
  if (work.status === "COMPLETED" || work.status === "DELAYED_COMPLETED" || work.status === "CLOSED") {
    if (!(await canEditTerminalProjectWork(currentUser))) {
      throw new Error("已完成或已关闭的需求不能删除");
    }
  }

  await prisma.quarterlyWork.update({
    where: { id: work.id },
    data: { deletedAt: new Date() },
  });
  await syncProjectWorkloadFromTasks(work.projectId);
  await recalcProjectWorkloadSnapshot(work.projectId, undefined, {
    autoMarkNonDevelopment: work.needsDevelopment === true && work.status !== "CLOSED",
  });

  await writeOperationLog(prisma, {
    targetType: "QUARTERLY_WORK",
    targetId: work.id,
    targetTitle: work.title,
    action: OPERATION_LOG_ACTION_DELETE,
    operatorId: currentUser.id,
    remark: `删除需求「${work.title}」`,
  });

  revalidateQuarterlyWork();
}

export async function deleteProject(formData: FormData) {
  const { currentUser } = await requireManageProjectAndValueTracking();
  const projectId = requiredString(formData.get("projectId"), "项目");
  const { departmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);

  const project = await prisma.project.findFirst({
    where: {
      id: projectId,
      ...getProjectManagementScopeWhere(currentUser, departmentOrgNodeId, scopedOrgNodeIds),
    },
    select: { id: true, title: true, status: true, planningStatus: true },
  });

  if (!project) throw new Error("项目不存在或无权限删除");
  if (project.planningStatus !== PLANNING_STATUS_PLANNED) {
    throw new Error("该记录是规划，请在目标规划页删除");
  }
  // 已终态项目删除需「项目需求编辑&删除」数据修正权限（保留历史数据与审计链）
  if (project.status === "COMPLETED" || project.status === "CLOSED") {
    if (!(await canEditTerminalProjectWork(currentUser))) {
      throw new Error("已完成或已关闭的项目不能删除");
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.requirementValueTrack.updateMany({
      where: { projectId: project.id, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    await tx.quarterlyWork.updateMany({
      where: { projectId: project.id, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    await tx.project.update({
      where: { id: project.id },
      data: { deletedAt: new Date() },
    });

    await writeOperationLog(tx, {
      targetType: "PROJECT",
      targetId: project.id,
      targetTitle: project.title,
      action: OPERATION_LOG_ACTION_DELETE,
      operatorId: currentUser.id,
      remark: `删除项目「${project.title}」`,
    });
  });

  revalidateQuarterlyWork();
  revalidatePath("/value-tracking");
}

export async function deleteProductGoal(formData: FormData) {
  const { currentUser } = await requireManageProductGoal();
  const productGoalId = requiredString(formData.get("productGoalId"), "产品目标");
  const { departmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);

  const productGoal = await prisma.productGoal.findFirst({
    where: {
      id: productGoalId,
      ...getProjectManagementScopeWhere(currentUser, departmentOrgNodeId, scopedOrgNodeIds),
    },
    select: { id: true, title: true },
  });

  if (!productGoal) throw new Error("产品目标不存在或无权限删除");

  await prisma.$transaction(async (tx) => {
    await tx.projectProductGoal.deleteMany({ where: { productGoalId: productGoal.id } });

    await tx.productGoal.update({
      where: { id: productGoal.id },
      data: { deletedAt: new Date() },
    });

    await writeOperationLog(tx, {
      targetType: "PRODUCT_GOAL",
      targetId: productGoal.id,
      targetTitle: productGoal.title,
      action: OPERATION_LOG_ACTION_DELETE,
      operatorId: currentUser.id,
      remark: `删除产品目标「${productGoal.title}」`,
    });
  });

  revalidateQuarterlyWork();
}

export async function updateProject(formData: FormData) {
  const { currentUser } = await requireManageProjectAndValueTracking();
  const projectId = requiredString(formData.get("projectId"), "项目");
  const title = requiredString(formData.get("title"), "项目名称");
  const productGoalIds = parseRequiredProductGoalIds(formData);
  const ownerId = requiredString(formData.get("ownerId"), "负责人");
  const departmentOrgNodeId = parseDepartmentOrgNodeId(formData.get("departmentOrgNodeId"));
  const status = parseProjectStatus(formData.get("status"));
  const needsDevelopment = parseRequiredBoolean(formData.get("needsDevelopment"), "是否开发项目");
  const description = (formData.get("description") as string)?.trim() || null;
  const expectedOutcome = (formData.get("expectedOutcome") as string)?.trim() || null;
  const workloadPersonDay = parseOptionalFloat(formData.get("workloadPersonDay"));
  const otherCost = (formData.get("otherCost") as string | null)?.trim() || null;
  const closeReason = (formData.get("closeReason") as string | null)?.trim() || null;
  if (status === "CLOSED" && !closeReason) {
    throw new Error("关闭状态的项目必须填写关闭原因");
  }
  const startQuarter = (formData.get("startQuarter") as string)?.trim() || null;
  const endQuarter = (formData.get("endQuarter") as string)?.trim() || null;
  const { departmentOrgNodeId: scopeDepartmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);
  const scopeWhere = getProjectManagementScopeWhere(currentUser, scopeDepartmentOrgNodeId, scopedOrgNodeIds);

  const project = await prisma.project.findFirst({
    where: { id: projectId, ...scopeWhere },
    select: {
      id: true,
      status: true,
      ownerId: true,
      launchedAt: true,
      completedAt: true,
      title: true,
      description: true,
      expectedOutcome: true,
      startQuarter: true,
      endQuarter: true,
      workloadPersonDay: true,
      otherCost: true,
      needsDevelopment: true,
      planningStatus: true,
    },
  });
  if (!project) throw new Error("项目不存在或无权限编辑");
  if (project.planningStatus !== PLANNING_STATUS_PLANNED) {
    throw new Error("该记录是规划，请在目标规划页操作");
  }
  // 已终态项目编辑需「项目需求编辑&删除」数据修正权限（改动仍会同步价值跟踪并重算首版完成度）
  if (project.status === "COMPLETED" || project.status === "CLOSED") {
    if (!(await canEditTerminalProjectWork(currentUser))) {
      throw new Error("已完成或已关闭的项目不能编辑");
    }
  }

  // 已上线过的项目不能改为非开发项目（会抹掉首版完成度分界）
  if (project.launchedAt && !needsDevelopment) {
    throw new Error("项目已上线，不能再改为非开发项目");
  }
  if (!needsDevelopment) {
    const devRequirementCount = await prisma.quarterlyWork.count({
      where: {
        projectId: project.id,
        deletedAt: null,
        needsDevelopment: true,
        status: { not: "CLOSED" },
      },
    });
    if (devRequirementCount > 0) {
      throw new Error(
        `项目下仍有 ${devRequirementCount} 条需开发的需求，不能改为非开发项目。请先将这些需求改为「否」或关闭`,
      );
    }
  }

  assertProjectStatusTransition(project.status, status, needsDevelopment);
  // 同一次保存可能同时切换「是否开发项目」，完成前校验以表单新值为准
  await assertDevProjectRequirementsBeforeCompletion({ ...project, needsDevelopment }, status);
  await assertDevProjectRequirementsSettledBeforeCompletion(project.id, status, needsDevelopment);
  await assertLaunchedProjectHasCompletedRequirement(project.id, status);

  const taskCount = await countProjectTasks(project.id);
  const resolvedWorkloadPersonDay = taskCount > 0
    ? await getProjectTaskWorkloadSum(project.id)
    : workloadPersonDay;

  if ((status === "LAUNCHED" || status === "COMPLETED") && resolvedWorkloadPersonDay === null) {
    throw new Error("项目状态为已上线或已完成时，工作量(人天)为必填项");
  }
  if (status === "LAUNCHED" && !parseLaunchedAtInput(formData.get("launchedAt"))) {
    throw new Error("项目状态为已上线时，上线时间为必填项");
  }
  if (status === "COMPLETED" && !parseDateTimeInput(formData.get("completedAt"))) {
    throw new Error("项目状态为已完成时，完成时间为必填项");
  }

  await validateProductGoalIds(productGoalIds, scopeWhere);

  const owner = await findEditableOwner(currentUser, ownerId, departmentOrgNodeId);
  const becameLaunched = status === "LAUNCHED" && project.status !== "LAUNCHED";
  // 终态项目可被授予「项目需求编辑&删除」权限的用户再编辑：status 保持已完成时不重复触发完成动作
  const becameCompleted = status === "COMPLETED" && project.status !== "COMPLETED";
  const valueTrackInit = getValueTrackInitForLaunchedStatus(status, project.status);
  // 已完成的开发项目也可录入上线时间（作为首版完成度分界）
  const acceptsLaunchedAtInput = status === "LAUNCHED" || (status === "COMPLETED" && needsDevelopment);
  const nextLaunchedAt = acceptsLaunchedAtInput
    ? (parseLaunchedAtInput(formData.get("launchedAt")) ?? project.launchedAt)
    : getProjectLaunchedAtByStatus(status, project.launchedAt);
  const nextCompletedAt = resolveProjectCompletedAtByStatus(status, formData.get("completedAt"), project.completedAt);
  if (status === "LAUNCHED" && !nextLaunchedAt) {
    throw new Error("项目状态为已上线时，上线时间为必填项");
  }
  // 已完成开发项目的上线时间是首版完成度分界：转为开发项目、或历史已完成但缺上线时间的开发项目，都必填
  const completedDevNeedsLaunchedAt = status === "COMPLETED" && needsDevelopment
    && (project.needsDevelopment !== true || !project.launchedAt);
  if (completedDevNeedsLaunchedAt && !nextLaunchedAt) {
    throw new Error("已完成的开发项目必须填写上线时间（作为首版完成度分界）");
  }
  if (status === "COMPLETED" && nextLaunchedAt && nextCompletedAt
    && toBusinessDate(nextLaunchedAt).getTime() > toBusinessDate(nextCompletedAt).getTime()) {
    throw new Error("上线时间不能晚于完成时间");
  }

  // 上线时间是首版完成度的核心分界点，修改受保护：
  // - 已有最终冻结快照：禁止修改，需走管理员数据修正流程；
  // - 已有价值跟踪记录：允许产品管理权限修改，并重算未冻结任务的检查点/截止日期；
  const launchedAtChanged = Boolean(
    nextLaunchedAt
    && project.launchedAt
    && toBusinessDate(nextLaunchedAt).getTime() !== toBusinessDate(project.launchedAt).getTime(),
  );
  if (launchedAtChanged) {
    const finalizedTrack = await prisma.requirementValueTrack.findFirst({
      where: { projectId: project.id, deletedAt: null, isFinal: true },
      select: { id: true },
    });
    if (finalizedTrack) {
      throw new Error("项目已完成最终价值确认，禁止修改上线时间；如需更正请走管理员数据修正流程");
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.project.update({
      where: { id: project.id },
      data: {
        title,
        description,
        expectedOutcome,
        workloadPersonDay: resolvedWorkloadPersonDay,
        otherCost,
        closeReason,
        startQuarter,
        endQuarter,
        status,
        needsDevelopment,
        ownerId: owner.id,
        orgNodeId: owner.orgNodeId,
        launchedAt: nextLaunchedAt,
        completedAt: nextCompletedAt,
        ...(valueTrackInit ?? {}),
      },
    });
    await replaceProjectProductGoals(tx, project.id, productGoalIds);
    if (taskCount > 0) {
      await syncProjectWorkloadFromTasks(project.id, tx);
    }

    await handleProjectFirstLaunch(tx, {
      projectId: project.id,
      previousStatus: project.status,
      status,
      launchedAt: nextLaunchedAt,
    });

    if (launchedAtChanged && nextLaunchedAt) {
      // 重算未冻结任务的检查点/截止日期；已填报的记录保留原快照，仅同步时间轴
      const pendingTasks = await tx.requirementValueTrack.findMany({
        where: { projectId: project.id, deletedAt: null, isFinal: false, trackingSequence: { in: [1, 2] } },
        select: { id: true, trackingSequence: true },
      });
      for (const task of pendingTasks) {
        if (task.trackingSequence !== 1 && task.trackingSequence !== 2) continue;
        const dates = getValueTrackingTaskDates(nextLaunchedAt, task.trackingSequence);
        await tx.requirementValueTrack.update({
          where: { id: task.id },
          data: {
            periodStartAt: dates.periodStartAt,
            checkpointAt: dates.checkpointAt,
            deadlineAt: dates.deadlineAt,
          },
        });
      }
    }

    const cascadeOpenRequirements = (status === "CLOSED" || (status === "COMPLETED" && !needsDevelopment))
      && project.status !== status;
    if (cascadeOpenRequirements) {
      await cascadeTerminalStatusToOpenRequirements(tx, project.id, status === "CLOSED" ? "CLOSED" : "COMPLETED", nextCompletedAt);
    }
  });

  // 上线时间变更后重算首版完成度快照
  await recalcProjectWorkloadSnapshot(project.id, undefined, { autoMarkNonDevelopment: false });

  if (project.ownerId !== owner.id) {
    await emitProjectAssigned(project.id);
  }
  if (becameLaunched) {
    await emitProjectLaunched(project.id);
  }
  if (becameCompleted) {
    await emitProjectCompleted(project.id);
  }

  const projectOwnerNameById = await resolveUserNames([project.ownerId, owner.id]);
  const projectUpdateRemark = buildFieldChangeRemark([
    { label: "项目名称", previous: project.title, next: title },
    {
      label: "是否开发项目",
      previous: project.needsDevelopment === null || project.needsDevelopment === undefined ? null : (project.needsDevelopment ? "是" : "否"),
      next: needsDevelopment ? "是" : "否",
    },
    { label: "负责人", previous: projectOwnerNameById.get(project.ownerId), next: projectOwnerNameById.get(owner.id) },
    { label: "项目状态", previous: PROJECT_STATUS_LABELS[project.status], next: PROJECT_STATUS_LABELS[status] },
    {
      label: "上线时间",
      previous: project.launchedAt ? formatBusinessDate(project.launchedAt) : null,
      next: nextLaunchedAt ? formatBusinessDate(nextLaunchedAt) : null,
    },
    {
      label: "规划周期",
      previous: project.startQuarter ? `${project.startQuarter}~${project.endQuarter ?? project.startQuarter}` : null,
      next: startQuarter ? `${startQuarter}~${endQuarter ?? startQuarter}` : null,
    },
    { label: "项目描述", previous: project.description, next: description },
    { label: "预期收益", previous: project.expectedOutcome, next: expectedOutcome },
    { label: "工作量(人天)", previous: project.workloadPersonDay, next: resolvedWorkloadPersonDay },
    { label: "其他成本", previous: project.otherCost, next: otherCost },
  ]);
  if (projectUpdateRemark) {
    await writeOperationLog(prisma, {
      targetType: "PROJECT",
      targetId: project.id,
      targetTitle: title,
      action: OPERATION_LOG_ACTION_UPDATE,
      operatorId: currentUser.id,
      remark: projectUpdateRemark,
    });
  }

  revalidateQuarterlyWork();
}

// ==================== 规划（目标规划页「规划」tab） ====================
// 规划与项目同表：planningStatus = PLANNING（规划中）/ PLANNED（已规划=正式项目）/ CANCELLED（已取消）。
// 规划行只允许 PLANNING 编辑；确认要做走 convertPlanToProject 转项目（不可逆）；取消/重新打开走 setPlanCancelled。

async function findEditablePlan(currentUser: ScopeUser, projectId: string) {
  const { departmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);
  const plan = await prisma.project.findFirst({
    where: {
      id: projectId,
      ...getProjectManagementScopeWhere(currentUser, departmentOrgNodeId, scopedOrgNodeIds),
    },
    select: { id: true, title: true, status: true, planningStatus: true },
  });
  if (!plan) throw new Error("规划不存在或无权限操作");
  if (plan.planningStatus === PLANNING_STATUS_PLANNED) {
    throw new Error("该记录已进入项目流程，请在项目需求页操作");
  }
  return plan;
}

export async function createPlan(formData: FormData) {
  const { currentUser } = await requireManageProjectAndValueTracking();
  const title = requiredString(formData.get("title"), "规划名称");
  const productGoalIds = parseRequiredProductGoalIds(formData);
  const ownerId = requiredString(formData.get("ownerId"), "负责人");
  const departmentOrgNodeId = parseDepartmentOrgNodeId(formData.get("departmentOrgNodeId"));
  const description = requiredString(formData.get("description"), "规划描述");
  const expectedOutcome = requiredString(formData.get("expectedOutcome"), "预期收益");
  const needsDevelopment = parseRequiredBoolean(formData.get("needsDevelopment"), "是否需要开发");
  const startQuarter = parseRequiredQuarter(formData.get("startQuarter"), "起始季度");
  const endQuarter = parseRequiredQuarter(formData.get("endQuarter"), "结束季度");
  assertQuarterRange(startQuarter, endQuarter);
  const workloadPersonDay = parseOptionalFloat(formData.get("workloadPersonDay"));
  const owner = await findEditableOwner(currentUser, ownerId, departmentOrgNodeId);
  const { departmentOrgNodeId: scopeDepartmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);
  const scopeWhere = getProjectManagementScopeWhere(currentUser, scopeDepartmentOrgNodeId, scopedOrgNodeIds);
  await validateProductGoalIds(productGoalIds, scopeWhere);

  const created = await prisma.$transaction(async (tx) => {
    const plan = await tx.project.create({
      data: {
        title,
        description,
        expectedOutcome,
        startQuarter,
        endQuarter,
        ownerId: owner.id,
        orgNodeId: owner.orgNodeId,
        // 规划行的项目状态只是占位（不展示为项目），转项目时置 NOT_STARTED
        status: "NOT_STARTED",
        planningStatus: PLANNING_STATUS_PLANNING,
        needsDevelopment,
        workloadPersonDay,
        createdById: currentUser.id,
      },
    });
    await replaceProjectProductGoals(tx, plan.id, productGoalIds);
    return plan;
  });

  await writeOperationLog(prisma, {
    targetType: "PROJECT",
    targetId: created.id,
    targetTitle: title,
    action: OPERATION_LOG_ACTION_CREATE,
    operatorId: currentUser.id,
    remark: `新增规划「${title}」`,
  });

  revalidateQuarterlyWork();
}

export async function updatePlan(formData: FormData) {
  const { currentUser } = await requireManageProjectAndValueTracking();
  const projectId = requiredString(formData.get("projectId"), "规划");
  const title = requiredString(formData.get("title"), "规划名称");
  const productGoalIds = parseRequiredProductGoalIds(formData);
  const ownerId = requiredString(formData.get("ownerId"), "负责人");
  const departmentOrgNodeId = parseDepartmentOrgNodeId(formData.get("departmentOrgNodeId"));
  const description = requiredString(formData.get("description"), "规划描述");
  const expectedOutcome = requiredString(formData.get("expectedOutcome"), "预期收益");
  const needsDevelopment = parseRequiredBoolean(formData.get("needsDevelopment"), "是否需要开发");
  const startQuarter = parseRequiredQuarter(formData.get("startQuarter"), "起始季度");
  const endQuarter = parseRequiredQuarter(formData.get("endQuarter"), "结束季度");
  assertQuarterRange(startQuarter, endQuarter);
  const workloadPersonDay = parseOptionalFloat(formData.get("workloadPersonDay"));
  const plan = await findEditablePlan(currentUser, projectId);
  // 已取消的规划只能「重新打开」后再编辑
  if (plan.planningStatus === PLANNING_STATUS_CANCELLED) {
    throw new Error("已取消的规划请先重新打开再编辑");
  }
  const owner = await findEditableOwner(currentUser, ownerId, departmentOrgNodeId);
  const { departmentOrgNodeId: scopeDepartmentOrgNodeId, scopedOrgNodeIds } = await getProjectManagementDepartmentScope(currentUser);
  const scopeWhere = getProjectManagementScopeWhere(currentUser, scopeDepartmentOrgNodeId, scopedOrgNodeIds);
  await validateProductGoalIds(productGoalIds, scopeWhere);

  await prisma.$transaction(async (tx) => {
    await tx.project.update({
      where: { id: plan.id },
      data: {
        title,
        description,
        expectedOutcome,
        startQuarter,
        endQuarter,
        ownerId: owner.id,
        orgNodeId: owner.orgNodeId,
        needsDevelopment,
        workloadPersonDay,
      },
    });
    await replaceProjectProductGoals(tx, plan.id, productGoalIds);
  });

  await writeOperationLog(prisma, {
    targetType: "PROJECT",
    targetId: plan.id,
    targetTitle: title,
    action: OPERATION_LOG_ACTION_UPDATE,
    operatorId: currentUser.id,
    remark: `编辑规划「${title}」`,
  });

  revalidateQuarterlyWork();
}

/** 取消规划（PLANNING→CANCELLED）或重新打开（CANCELLED→PLANNING） */
export async function setPlanCancelled(formData: FormData) {
  const { currentUser } = await requireManageProjectAndValueTracking();
  const projectId = requiredString(formData.get("projectId"), "规划");
  const cancelled = parseRequiredBoolean(formData.get("cancelled"), "操作");
  const plan = await findEditablePlan(currentUser, projectId);
  const next = cancelled ? PLANNING_STATUS_CANCELLED : PLANNING_STATUS_PLANNING;
  if (plan.planningStatus === next) {
    throw new Error(cancelled ? "该规划已是已取消状态" : "该规划已是规划中状态");
  }
  await prisma.project.update({
    where: { id: plan.id },
    data: { planningStatus: next },
  });

  await writeOperationLog(prisma, {
    targetType: "PROJECT",
    targetId: plan.id,
    targetTitle: plan.title,
    action: OPERATION_LOG_ACTION_UPDATE,
    operatorId: currentUser.id,
    remark: cancelled ? `取消规划「${plan.title}」` : `重新打开规划「${plan.title}」`,
  });

  revalidateQuarterlyWork();
}

/** 规划确认要做：转项目（PLANNING→PLANNED，状态置 NOT_STARTED，不可逆，之后走项目管理） */
export async function convertPlanToProject(formData: FormData) {
  const { currentUser } = await requireManageProjectAndValueTracking();
  const projectId = requiredString(formData.get("projectId"), "规划");
  const plan = await findEditablePlan(currentUser, projectId);
  if (plan.planningStatus === PLANNING_STATUS_CANCELLED) {
    throw new Error("已取消的规划请先重新打开再转项目");
  }
  await prisma.project.update({
    where: { id: plan.id },
    data: { planningStatus: PLANNING_STATUS_PLANNED, status: "NOT_STARTED" },
  });

  await writeOperationLog(prisma, {
    targetType: "PROJECT",
    targetId: plan.id,
    targetTitle: plan.title,
    action: OPERATION_LOG_ACTION_UPDATE,
    operatorId: currentUser.id,
    remark: `规划「${plan.title}」确认要做，转为项目（未启动）`,
  });

  await emitProjectAssigned(plan.id);
  revalidateQuarterlyWork();
}

export async function deletePlan(formData: FormData) {
  const { currentUser } = await requireManageProjectAndValueTracking();
  const projectId = requiredString(formData.get("projectId"), "规划");
  const plan = await findEditablePlan(currentUser, projectId);
  const requirementCount = await prisma.quarterlyWork.count({
    where: { projectId: plan.id, deletedAt: null },
  });
  if (requirementCount > 0) {
    throw new Error("该规划下存在需求，请先删除需求后再删除规划");
  }
  await prisma.$transaction(async (tx) => {
    await tx.projectProductGoal.deleteMany({ where: { projectId: plan.id } });
    await tx.project.delete({ where: { id: plan.id } });
  });

  await writeOperationLog(prisma, {
    targetType: "PROJECT",
    targetId: plan.id,
    targetTitle: plan.title,
    action: OPERATION_LOG_ACTION_DELETE,
    operatorId: currentUser.id,
    remark: `删除规划「${plan.title}」`,
  });

  revalidateQuarterlyWork();
}
