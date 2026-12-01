"use server";

import type { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { requireCurrentUser } from "@/server/auth/current-user";
import { prisma } from "@/server/db/prisma";
import { getDescendantOrgNodeIds } from "@/server/organization/org-tree-utils";
import { resolveAuthorizedOrgNodeIds, resolvePermissionCoverage } from "@/server/permissions/permission-resolver";
import { orgPermissionModuleKeys, talentAbilityKeys } from "@/server/permissions/permission-constants";
import { emptyReviewConfig, mutateReviewTemplate, newReviewConfigItem, serializeReviewConfig, syncLegacyReviewConfig } from "./review-template-store";
import { expectedReviewRevision, projectReviewTemplateConfig, readReviewTemplateConfig, validateReviewTemplateDraft, type ReviewTemplateConfig } from "./review-template-config";
import { calculateTalentReview, resolveTalentNineBoxAxis, validateGradeThresholds } from "./review-engine";

function value(formData: FormData, key: string) { const result = String(formData.get(key) ?? "").trim(); if (!result) throw new Error(`${key} 不能为空`); return result; }
function numberValue(formData: FormData, key: string) { const result = Number(value(formData, key)); if (!Number.isFinite(result)) throw new Error(`${key} 必须是数字`); return result; }
function positiveIntegerValue(formData: FormData, key: string) { const result = numberValue(formData, key); if (!Number.isInteger(result) || result <= 0) throw new Error(`${key} 必须是正整数`); return result; }
function optionalValue(formData: FormData, key: string) { return String(formData.get(key) ?? "").trim() || null; }
async function requireAbility(abilityKey: (typeof talentAbilityKeys)[keyof typeof talentAbilityKeys]) { const user = await requireCurrentUser(); const coverage = await resolvePermissionCoverage(user, orgPermissionModuleKeys.talent, abilityKey); if (!coverage.hasPermission) throw new Error("没有相应的人才盘点权限"); return user; }
async function assertDepartment(user: Awaited<ReturnType<typeof requireCurrentUser>>, departmentOrgNodeId: string, abilityKey: (typeof talentAbilityKeys)[keyof typeof talentAbilityKeys]) { const ids = await resolveAuthorizedOrgNodeIds(user, orgPermissionModuleKeys.talent, abilityKey); if (ids !== null && !ids.includes(departmentOrgNodeId)) throw new Error("不能操作该部门的盘点数据"); }
async function assertParticipantScope(user: Awaited<ReturnType<typeof requireCurrentUser>>, orgNodeId: string | null, abilityKey: (typeof talentAbilityKeys)[keyof typeof talentAbilityKeys]) { const ids = await resolveAuthorizedOrgNodeIds(user, orgPermissionModuleKeys.talent, abilityKey); if (ids !== null && (!orgNodeId || !ids.includes(orgNodeId))) throw new Error("不能评价该组织范围内的员工"); }
async function audit(targetType: string, targetId: string, action: string, actorId: string, after: unknown) { await prisma.talentActionLog.create({ data: { targetType, targetId, action, actorId, afterJson: JSON.stringify(after) } }); }
async function editableTemplate(user: Awaited<ReturnType<typeof requireCurrentUser>>, id: string) { const template = await prisma.talentReviewTemplateVersion.findUnique({ where: { id } }); if (!template || template.status !== "DRAFT") throw new Error("只能修改草稿模板"); await assertDepartment(user, template.departmentOrgNodeId, talentAbilityKeys.manageConfig); return template; }
function revalidateTalentReview() { revalidatePath("/talent"); revalidatePath("/talent/config/reviews"); revalidatePath("/talent/reviews"); }

const defaultNineBoxDefinitions = [
  { code: "LOW_LOW", label: "问题员工", potentialBand: 0, performanceBand: 0, colorToken: "danger" },
  { code: "MID_LOW", label: "基本胜任", potentialBand: 0, performanceBand: 1, colorToken: "warning" },
  { code: "HIGH_LOW", label: "熟练员工", potentialBand: 0, performanceBand: 2, colorToken: "warning" },
  { code: "LOW_MID", label: "差距员工", potentialBand: 1, performanceBand: 0, colorToken: "default" },
  { code: "MID_MID", label: "中坚力量", potentialBand: 1, performanceBand: 1, colorToken: "primary" },
  { code: "HIGH_MID", label: "绩效之星", potentialBand: 1, performanceBand: 2, colorToken: "warning" },
  { code: "LOW_HIGH", label: "待发展者", potentialBand: 2, performanceBand: 0, colorToken: "warning" },
  { code: "MID_HIGH", label: "潜力之星", potentialBand: 2, performanceBand: 1, colorToken: "warning" },
  { code: "HIGH_HIGH", label: "超级明星", potentialBand: 2, performanceBand: 2, colorToken: "danger" },
] as const;
const legacyNineBoxLabels: Record<string, string> = { LOW_LOW: "观察", MID_LOW: "稳定贡献", HIGH_LOW: "明星员工", LOW_MID: "待发展", MID_MID: "中坚力量", HIGH_MID: "核心骨干", LOW_HIGH: "潜力新星", MID_HIGH: "高潜中绩", HIGH_HIGH: "高潜高绩" };

function threeScoreBands(minScore: number, maxScore: number) {
  const round = (score: number) => Number(score.toFixed(4));
  if (Number.isInteger(minScore) && Number.isInteger(maxScore)) {
    const count = maxScore - minScore + 1;
    const firstEnd = minScore + Math.ceil(count / 3) - 1;
    const secondEnd = firstEnd + Math.ceil((count - (firstEnd - minScore + 1)) / 2);
    return [[minScore, firstEnd], [firstEnd + 1, secondEnd], [secondEnd + 1, maxScore]] as const;
  }
  const firstBoundary = round(minScore + (maxScore - minScore) / 3);
  const secondBoundary = round(minScore + ((maxScore - minScore) * 2) / 3);
  return [[minScore, firstBoundary], [firstBoundary, secondBoundary], [secondBoundary, maxScore]] as const;
}

async function changeTemplate<T>(user: Awaited<ReturnType<typeof requireCurrentUser>>, id: string, formData: FormData,
  change: (tx: Prisma.TransactionClient, template: Awaited<ReturnType<typeof editableTemplate>>, config: ReviewTemplateConfig) => Promise<T>) {
  await editableTemplate(user, id);
  return mutateReviewTemplate(id, expectedReviewRevision(formData), change);
}

async function replaceDefaultNineBoxRules(tx: Prisma.TransactionClient, templateVersionId: string, config: ReviewTemplateConfig, labels: Record<string, string> = {}) {
  const dimensions = await tx.talentReviewDimension.findMany({ where: { templateVersionId } });
  if (!config.ratings.length) throw new Error("请先配置评分档，再生成九宫格");
  const scores = config.ratings.map((item) => item.numericScore);
  const ratingMin = Math.min(...scores), ratingMax = Math.max(...scores);
  if (ratingMax <= 0 || ratingMin < 0) throw new Error("评分档分值无效，不能生成九宫格");
  function bands(category: "POTENTIAL" | "PERFORMANCE") {
    const rows = dimensions.filter((item) => resolveTalentNineBoxAxis(item) === category);
    if (!rows.length) throw new Error(category === "POTENTIAL" ? "请至少配置一个发展潜力维度" : "请至少配置一个当前绩效维度");
    const max = rows.reduce((sum, item) => sum + item.maxScore * item.weight, 0);
    const min = rows.reduce((sum, item) => sum + item.maxScore * item.weight * ratingMin / ratingMax, 0);
    return threeScoreBands(Number(min.toFixed(4)), Number(max.toFixed(4)));
  }
  const potential = bands("POTENTIAL"), performance = bands("PERFORMANCE");
  config.boxes = defaultNineBoxDefinitions.map((item, index) => {
    const existing = config.boxes.find((box) => box.code === item.code);
    return { ...(existing ?? newReviewConfigItem((index + 1) * 10)), updatedAt: new Date().toISOString(), code: item.code,
      label: !labels[item.code]?.trim() || labels[item.code]?.trim() === legacyNineBoxLabels[item.code] ? item.label : labels[item.code].trim(),
      potentialMin: potential[item.potentialBand][0], potentialMax: potential[item.potentialBand][1],
      performanceMin: performance[item.performanceBand][0], performanceMax: performance[item.performanceBand][1], colorToken: item.colorToken };
  });
  return config.boxes;
}

export async function createTalentReviewTemplate(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.manageConfig), departmentOrgNodeId = value(formData, "departmentOrgNodeId");
  await assertDepartment(user, departmentOrgNodeId, talentAbilityKeys.manageConfig);
  const row = await prisma.talentReviewTemplateVersion.create({ data: { ...emptyReviewConfig, departmentOrgNodeId,
    code: `TRM_${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`, name: value(formData, "name"), version: 1,
    kpiWeight: 0.6, reviewWeight: 0.4, description: optionalValue(formData, "description"), createdById: user.id } });
  await audit("TalentReviewTemplateVersion", row.id, "CREATE", user.id, row); revalidateTalentReview();
}

export async function updateTalentReviewTemplate(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.manageConfig), id = value(formData, "id");
  const row = await changeTemplate(user, id, formData, async (tx) => tx.talentReviewTemplateVersion.update({ where: { id },
    data: { name: value(formData, "name"), description: optionalValue(formData, "description") } }));
  await audit("TalentReviewTemplateVersion", id, "UPDATE_DRAFT", user.id, row); revalidateTalentReview();
}

export async function updateTalentAbilityCalculationWeights(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.manageConfig), id = value(formData, "id");
  const kpiWeight = numberValue(formData, "kpiWeight"), reviewWeight = numberValue(formData, "reviewWeight");
  if (kpiWeight < 0 || kpiWeight > 1 || reviewWeight < 0 || reviewWeight > 1) throw new Error("权重必须在 0 到 1 之间");
  if (Number((kpiWeight + reviewWeight).toFixed(4)) !== 1) throw new Error("KPI 权重与人才盘点权重之和必须等于 1");
  const row = await changeTemplate(user, id, formData, async (tx) => tx.talentReviewTemplateVersion.update({ where: { id }, data: { kpiWeight, reviewWeight } }));
  await audit("TalentReviewTemplateVersion", id, "UPDATE_WEIGHTS", user.id, row); revalidateTalentReview();
}

export async function cloneTalentReviewTemplateVersion(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.manageConfig), sourceId = value(formData, "sourceId");
  const source = await prisma.talentReviewTemplateVersion.findFirst({ where: { id: sourceId, deletedAt: null } });
  if (!source) throw new Error("源模型不存在");
  await assertDepartment(user, source.departmentOrgNodeId, talentAbilityKeys.manageConfig);
  const row = await prisma.$transaction(async (tx) => {
    const current = await tx.talentReviewTemplateVersion.findUniqueOrThrow({ where: { id: sourceId } });
    if (current.deletedAt || current.configRevision !== expectedReviewRevision(formData)) throw new Error("源模板已更新，请刷新后重新复制");
    const config = readReviewTemplateConfig(current);
    const copy = <T extends { id: string; sortOrder: number }>(items: T[]) => items.map((item) => ({ ...item, ...newReviewConfigItem(item.sortOrder) }));
    const latest = await tx.talentReviewTemplateVersion.aggregate({ where: { departmentOrgNodeId: current.departmentOrgNodeId, code: current.code }, _max: { version: true } });
    const target = await tx.talentReviewTemplateVersion.create({ data: { departmentOrgNodeId: current.departmentOrgNodeId, code: current.code,
      name: current.name, version: (latest._max.version ?? current.version) + 1, kpiWeight: current.kpiWeight, reviewWeight: current.reviewWeight,
      description: optionalValue(formData, "description") ?? `基于 V${current.version} 复制`, createdById: user.id,
      ...serializeReviewConfig({ ratings: copy(config.ratings), thresholds: copy(config.thresholds), boxes: copy(config.boxes) }) } });
    await syncLegacyReviewConfig(tx, target.id, readReviewTemplateConfig(target));
    const dimensions = await tx.talentReviewDimension.findMany({ where: { templateVersionId: sourceId } });
    await tx.talentReviewDimension.createMany({ data: dimensions.map(({ code, name, category, weight, maxScore, sortOrder, isRequired }) =>
      ({ templateVersionId: target.id, code, name, category, weight, maxScore, sortOrder, isRequired })) });
    return target;
  });
  await audit("TalentReviewTemplateVersion", row.id, "CLONE_VERSION", user.id, { sourceId, version: row.version }); revalidateTalentReview();
}

export async function deleteTalentReviewRule(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.manageConfig), ruleType = value(formData, "ruleType"), id = value(formData, "id");
  const dimension = ruleType === "DIMENSION" ? await prisma.talentReviewDimension.findUnique({ where: { id } }) : null;
  const templateId = dimension?.templateVersionId ?? value(formData, "templateVersionId");
  await changeTemplate(user, templateId, formData, async (tx, _template, config) => {
    if (ruleType === "DIMENSION") {
      if (!dimension) throw new Error("评价维度不存在");
      await tx.talentReviewDimension.delete({ where: { id } });
    } else {
      const key = ruleType === "RATING" ? "ratings" : ruleType === "THRESHOLD" ? "thresholds" : ruleType === "NINE_BOX" ? "boxes" : null;
      if (!key || !config[key].some((item) => item.id === id)) throw new Error("规则不存在");
      if (key === "ratings") config.ratings = config.ratings.filter((item) => item.id !== id);
      else if (key === "thresholds") config.thresholds = config.thresholds.filter((item) => item.id !== id);
      else config.boxes = config.boxes.filter((item) => item.id !== id);
    }
  });
  await audit("TalentReviewRule", id, "DELETE_DRAFT_RULE", user.id, { ruleType, templateVersionId: templateId }); revalidateTalentReview();
}

export async function initializeDefaultTalentReviewTemplate(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.manageConfig), templateVersionId = value(formData, "templateVersionId");
  await changeTemplate(user, templateVersionId, formData, async (tx, _template, config) => {
    if (await tx.talentReviewDimension.count({ where: { templateVersionId } }) || config.ratings.length || config.thresholds.length || config.boxes.length) {
      throw new Error("模板已有配置，不能重复初始化");
    }
    await tx.talentReviewDimension.createMany({ data: [
      ["LOYALTY", "忠诚度", "POTENTIAL"], ["ATTITUDE", "工作态度", "PERFORMANCE"], ["FIT", "匹配度", "POTENTIAL"],
      ["GROWTH", "成长性", "POTENTIAL"], ["CAPABILITY", "能力度", "PERFORMANCE"], ["OUTPUT", "产出度", "PERFORMANCE"],
    ].map(([code, name, category], i) => ({ templateVersionId, code, name, category, weight: 1, maxScore: 5, sortOrder: (i + 1) * 10, isRequired: true })) });
    config.ratings = [["S", "杰出", 5], ["A", "优秀", 4], ["B", "普通", 3], ["C", "略差", 2], ["D", "淘汰", 1]].map(([code, label, numericScore], i) =>
      ({ ...newReviewConfigItem((i + 1) * 10), code: String(code), label: String(label), numericScore: Number(numericScore) }));
    config.thresholds = [["S", "杰出", 25, 30], ["A", "优秀", 19, 24], ["B", "普通", 13, 18], ["C", "略差", 7, 12], ["D", "淘汰", 0, 6]].map(([gradeCode, label, minScore, maxScore], i) =>
      ({ ...newReviewConfigItem((i + 1) * 10), gradeCode: String(gradeCode), label: String(label), minScore: Number(minScore), maxScore: Number(maxScore) }));
    // Preserve the existing initialization ranges; publication regenerates them
    // using the established axis calculation, never during historical migration.
    const labels = [["LOW_LOW", "观察"], ["MID_LOW", "稳定贡献"], ["HIGH_LOW", "明星员工"], ["LOW_MID", "待发展"], ["MID_MID", "中坚力量"], ["HIGH_MID", "核心骨干"], ["LOW_HIGH", "潜力新星"], ["MID_HIGH", "高潜中绩"], ["HIGH_HIGH", "高潜高绩"]];
    const ranges = [[2, 4], [5, 7], [8, 10]];
    config.boxes = labels.map(([code, label], i) => { const p = Math.floor(i / 3), f = i % 3; return {
      ...newReviewConfigItem((i + 1) * 10), code, label, potentialMin: ranges[p][0], potentialMax: ranges[p][1],
      performanceMin: ranges[f][0], performanceMax: ranges[f][1], colorToken: p === 2 || f === 2 ? "success" : p === 1 || f === 1 ? "primary" : "default" }; });
  });
  await audit("TalentReviewTemplateVersion", templateVersionId, "INITIALIZE_DEFAULT", user.id, { templateVersionId }); revalidateTalentReview();
}

export async function addTalentReviewDimension(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.manageConfig), templateVersionId = value(formData, "templateVersionId");
  const row = await changeTemplate(user, templateVersionId, formData, async (tx) => {
    const count = await tx.talentReviewDimension.count({ where: { templateVersionId } });
    return tx.talentReviewDimension.create({ data: { templateVersionId, code: `DIM_${randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`,
      name: value(formData, "name"), category: value(formData, "category"), weight: 1, maxScore: positiveIntegerValue(formData, "maxScore"), sortOrder: (count + 1) * 10, isRequired: formData.get("isRequired") === "on" } });
  });
  await audit("TalentReviewDimension", row.id, "CREATE", user.id, row); revalidateTalentReview();
}

function batchInput(formData: FormData, key: string, max: number) {
  let rows: unknown;
  try { rows = JSON.parse(value(formData, key)); } catch { throw new Error("配置数据格式无效"); }
  if (!Array.isArray(rows) || !rows.length || rows.length > max) throw new Error(`请添加 1 至 ${max} 项配置`);
  return rows.map((row, index): Record<string, unknown> => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error(`第 ${index + 1} 项格式无效`);
    return row as Record<string, unknown>;
  });
}
export async function addTalentReviewDimensions(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.manageConfig), templateVersionId = value(formData, "templateVersionId");
  const rows = batchInput(formData, "dimensionsJson", 50).map((item) => {
    const name = String(item.name ?? "").trim(), category = String(item.category ?? "").trim(), maxScore = Number(item.maxScore);
    if (!name || !["VALUE", "POTENTIAL", "PERFORMANCE"].includes(category) || !Number.isInteger(maxScore) || maxScore <= 0) throw new Error("评价维度名称、分类或满分无效");
    return { name, category, maxScore, isRequired: item.isRequired !== false };
  });
  const created = await changeTemplate(user, templateVersionId, formData, async (tx) => {
    const count = await tx.talentReviewDimension.count({ where: { templateVersionId } });
    return tx.talentReviewDimension.createMany({ data: rows.map((item, i) => ({ ...item, templateVersionId,
      code: `DIM_${randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`, weight: 1, sortOrder: (count + i + 1) * 10 })) });
  });
  await audit("TalentReviewTemplateVersion", templateVersionId, "BATCH_ADD_DIMENSIONS", user.id, { count: created.count, rows }); revalidateTalentReview();
}
export async function updateTalentReviewDimension(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.manageConfig), id = value(formData, "id");
  const before = await prisma.talentReviewDimension.findUnique({ where: { id } });
  if (!before) throw new Error("评价维度不存在");
  const row = await changeTemplate(user, before.templateVersionId, formData, async (tx) => tx.talentReviewDimension.update({ where: { id }, data: { maxScore: positiveIntegerValue(formData, "maxScore") } }));
  await audit("TalentReviewDimension", id, "UPDATE_MAX_SCORE", user.id, { before, after: row }); revalidateTalentReview();
}

async function appendRatings(formData: FormData, input: Array<Record<string, unknown>>) {
  const user = await requireAbility(talentAbilityKeys.manageConfig), templateVersionId = value(formData, "templateVersionId");
  const rows = input.map((item) => {
    const code = String(item.code ?? "").trim().toUpperCase(), label = String(item.label ?? "").trim(), numericScore = Number(item.numericScore);
    if (!code || !label || !Number.isInteger(numericScore) || numericScore <= 0) throw new Error("评分等级、名称或分值无效");
    return { code, label, numericScore };
  });
  const created = await changeTemplate(user, templateVersionId, formData, async (_tx, _template, config) => {
    const added = rows.map((row, i) => ({ ...newReviewConfigItem((config.ratings.length + i + 1) * 10), ...row }));
    config.ratings.push(...added); return added;
  });
  await audit("TalentReviewTemplateVersion", templateVersionId, "BATCH_ADD_RATINGS", user.id, { rows: created }); revalidateTalentReview();
}
export async function addTalentRatingOption(formData: FormData) {
  await appendRatings(formData, [{ code: value(formData, "code"), label: value(formData, "label"), numericScore: positiveIntegerValue(formData, "numericScore") }]);
}
export async function addTalentRatingOptions(formData: FormData) { await appendRatings(formData, batchInput(formData, "ratingsJson", 20)); }

async function appendThresholds(formData: FormData, input: Array<Record<string, unknown>>) {
  const user = await requireAbility(talentAbilityKeys.manageConfig), templateVersionId = value(formData, "templateVersionId");
  const rows = input.map((item) => {
    const gradeCode = String(item.gradeCode ?? "").trim().toUpperCase(), label = String(item.label ?? "").trim(), minScore = Number(item.minScore), maxScore = Number(item.maxScore);
    if (!gradeCode || !label || !Number.isFinite(minScore) || !Number.isFinite(maxScore) || minScore < 0 || minScore > maxScore) throw new Error("等级名称或分数范围无效");
    return { gradeCode, label, minScore, maxScore };
  });
  const created = await changeTemplate(user, templateVersionId, formData, async (_tx, _template, config) => {
    const added = rows.map((row, i) => ({ ...newReviewConfigItem((config.thresholds.length + i + 1) * 10), ...row }));
    config.thresholds.push(...added); return added;
  });
  await audit("TalentReviewTemplateVersion", templateVersionId, "BATCH_ADD_THRESHOLDS", user.id, { rows: created }); revalidateTalentReview();
}
export async function addTalentGradeThreshold(formData: FormData) {
  await appendThresholds(formData, [{ gradeCode: value(formData, "gradeCode"), label: value(formData, "label"), minScore: numberValue(formData, "minScore"), maxScore: numberValue(formData, "maxScore") }]);
}
export async function addTalentGradeThresholds(formData: FormData) { await appendThresholds(formData, batchInput(formData, "thresholdsJson", 20)); }
export async function updateTalentReviewConfigItem(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.manageConfig), templateId = value(formData, "templateVersionId");
  const id = value(formData, "id"), ruleType = value(formData, "ruleType");
  const row = await changeTemplate(user, templateId, formData, async (_tx, _template, config) => {
    if (ruleType === "RATING") {
      const item = config.ratings.find((rating) => rating.id === id);
      if (!item) throw new Error("评分档不存在");
      item.label = value(formData, "label"); item.numericScore = positiveIntegerValue(formData, "numericScore");
      item.updatedAt = new Date().toISOString(); return item;
    }
    if (ruleType === "THRESHOLD") {
      const item = config.thresholds.find((threshold) => threshold.id === id);
      if (!item) throw new Error("等级区间不存在");
      item.label = value(formData, "label"); item.minScore = numberValue(formData, "minScore"); item.maxScore = numberValue(formData, "maxScore");
      item.updatedAt = new Date().toISOString(); return item;
    }
    throw new Error("不支持的配置类型");
  });
  await audit("TalentReviewRule", id, "UPDATE_DRAFT_RULE", user.id, { templateVersionId: templateId, ruleType, row }); revalidateTalentReview();
}
export async function addTalentNineBoxRule(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.manageConfig), templateVersionId = value(formData, "templateVersionId");
  const row = await changeTemplate(user, templateVersionId, formData, async (_tx, _template, config) => {
    const item = { ...newReviewConfigItem((config.boxes.length + 1) * 10), code: value(formData, "code"), label: value(formData, "label"),
      potentialMin: numberValue(formData, "potentialMin"), potentialMax: numberValue(formData, "potentialMax"), performanceMin: numberValue(formData, "performanceMin"),
      performanceMax: numberValue(formData, "performanceMax"), colorToken: value(formData, "colorToken") };
    config.boxes.push(item); return item;
  });
  await audit("TalentNineBoxRule", row.id, "CREATE", user.id, row); revalidateTalentReview();
}

export type TalentNineBoxActionState = { status: "idle" | "success" | "error"; message: string; requestId: string; clientRevision: number };
export async function saveDefaultTalentNineBoxRules(_previousState: TalentNineBoxActionState, formData: FormData): Promise<TalentNineBoxActionState> {
  const clientRevision = Number(formData.get("clientRevision") ?? 0);
  try {
    const user = await requireAbility(talentAbilityKeys.manageConfig), id = value(formData, "templateVersionId");
    const labels = Object.fromEntries(defaultNineBoxDefinitions.map((item) => [item.code, String(formData.get(`label_${item.code}`) ?? "").trim()]));
    const rows = await changeTemplate(user, id, formData, (tx, _template, config) => replaceDefaultNineBoxRules(tx, id, config, labels));
    await audit("TalentReviewTemplateVersion", id, "SAVE_DEFAULT_NINE_BOX", user.id, { rows }); revalidateTalentReview();
    return { status: "success", message: "九宫格已生成并保存", requestId: randomUUID(), clientRevision };
  } catch (error) { return { status: "error", message: error instanceof Error ? error.message : "九宫格保存失败，请稍后重试", requestId: randomUUID(), clientRevision }; }
}

export async function publishTalentReviewTemplate(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.manageConfig), id = value(formData, "id");
  const row = await changeTemplate(user, id, formData, async (tx, template, config) => {
    const dimensions = await tx.talentReviewDimension.findMany({ where: { templateVersionId: id } });
    if (!dimensions.length || !config.ratings.length || !config.thresholds.length) throw new Error("发布前请先完成评价维度、评分档和等级区间");
    if (Number((template.kpiWeight + template.reviewWeight).toFixed(4)) !== 1) throw new Error("KPI 权重与人才盘点权重之和必须等于 1");
    validateReviewTemplateDraft(config);
    validateGradeThresholds(config.thresholds, dimensions.reduce((sum, item) => sum + item.maxScore * item.weight, 0));
    await replaceDefaultNineBoxRules(tx, id, config, Object.fromEntries(config.boxes.map((item) => [item.code, item.label])));
    if (config.boxes.length !== 9) throw new Error("九宫格生成失败，请重新保存后再发布");
    await tx.talentReviewTemplateVersion.updateMany({ where: { departmentOrgNodeId: template.departmentOrgNodeId, code: template.code, status: "ACTIVE", id: { not: id } }, data: { status: "RETIRED" } });
    return tx.talentReviewTemplateVersion.update({ where: { id }, data: { ...serializeReviewConfig(config), status: "ACTIVE", publishedAt: new Date() } });
  });
  await audit("TalentReviewTemplateVersion", id, "PUBLISH", user.id, row); revalidateTalentReview();
}
export type TalentPublishActionState = { status: "idle" | "success" | "error"; message: string; requestId: string };
export async function publishTalentReviewTemplateWithState(_previousState: TalentPublishActionState, formData: FormData): Promise<TalentPublishActionState> {
  try { await publishTalentReviewTemplate(formData); return { status: "success", message: "人才盘点模型已发布", requestId: randomUUID() }; }
  catch (error) { return { status: "error", message: error instanceof Error ? error.message : "发布失败，请稍后重试", requestId: randomUUID() }; }
}
export async function deleteTalentReviewTemplate(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.manageConfig), id = value(formData, "id");
  await changeTemplate(user, id, formData, async (tx) => {
    await tx.talentReviewDimension.deleteMany({ where: { templateVersionId: id } });
    await tx.talentReviewTemplateVersion.delete({ where: { id } });
  });
  await audit("TalentReviewTemplateVersion", id, "DELETE_DRAFT", user.id, { id }); revalidateTalentReview();
}
export type TalentDeleteTemplateState = { status: "idle" | "success" | "error"; message: string; requestId: string };
export async function deleteTalentReviewTemplateWithState(_previousState: TalentDeleteTemplateState, formData: FormData): Promise<TalentDeleteTemplateState> {
  try { await deleteTalentReviewTemplate(formData); return { status: "success", message: "草稿模型已删除", requestId: randomUUID() }; }
  catch (error) { return { status: "error", message: error instanceof Error ? error.message : "删除失败，请稍后重试", requestId: randomUUID() }; }
}

export async function createTalentReviewCycle(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.calibrateReview); const departmentOrgNodeId = value(formData, "departmentOrgNodeId"); await assertDepartment(user, departmentOrgNodeId, talentAbilityKeys.calibrateReview);
  const templateVersionId = value(formData, "templateVersionId"); const template = await prisma.talentReviewTemplateVersion.findFirst({ where: { id: templateVersionId, departmentOrgNodeId, status: "ACTIVE", deletedAt: null } }); if (!template) throw new Error("请选择本部门已发布的盘点模板");
  const year = numberValue(formData, "year"); const halfYear = numberValue(formData, "halfYear"); if (![1, 2].includes(halfYear)) throw new Error("盘点周期必须为上半年或下半年");
  const selectedUserIds = [...new Set(formData.getAll("participantUserIds").map((item) => String(item).trim()).filter(Boolean))];
  if (selectedUserIds.length === 0) throw new Error("请至少选择一名盘点成员");
  const orgNodeIds = await getDescendantOrgNodeIds(departmentOrgNodeId);
  const users = await prisma.user.findMany({ where: { id: { in: selectedUserIds }, orgNodeId: { in: orgNodeIds }, roleType: { in: ["TEAM_LEADER", "MEMBER"] }, isActive: true, deletedAt: null }, select: { id: true, name: true, orgNodeId: true } });
  if (users.length !== selectedUserIds.length) throw new Error("九宫格盘点不包含部门主管，主管请使用管理层评价模型");
  const conflict = await prisma.talentReviewParticipant.findFirst({ where: { userId: { in: selectedUserIds }, periodYear: year, periodHalfYear: halfYear }, select: { userId: true } });
  if (conflict) { const employeeName = users.find((item) => item.id === conflict.userId)?.name; throw new Error(`${employeeName ?? "所选员工"}已参加本期其他盘点批次，同一员工每半年只能参加一个批次`); }
  const profiles = await prisma.employeeTalentProfile.findMany({ where: { userId: { in: selectedUserIds }, deletedAt: null } }); const profileByUserId = new Map(profiles.map((row) => [row.userId, row]));
  const name = `${year}年${halfYear === 1 ? "上半年" : "下半年"}人才盘点`;
  const cycle = await prisma.$transaction(async (tx) => { const row = await tx.talentReviewCycle.create({ data: { year, halfYear, name, departmentOrgNodeId, templateVersionId, status: "IN_PROGRESS", startedAt: new Date(), createdById: user.id } }); await tx.talentReviewParticipant.createMany({ data: users.map((person) => ({ cycleId: row.id, userId: person.id, periodYear: year, periodHalfYear: halfYear, orgNodeIdSnapshot: person.orgNodeId, jobRoleIdSnapshot: profileByUserId.get(person.id)?.jobRoleId ?? null, jobLevelIdSnapshot: profileByUserId.get(person.id)?.jobLevelId ?? null, reviewerId: user.id })) }); return row; });
  await audit("TalentReviewCycle", cycle.id, "CREATE_AND_START", user.id, { ...cycle, participantCount: users.length }); revalidateTalentReview();
}

export type TalentReviewCycleActionState = { status: "idle" | "success" | "error"; message: string; requestId: string };
export async function createTalentReviewCycleWithState(_previousState: TalentReviewCycleActionState, formData: FormData): Promise<TalentReviewCycleActionState> {
  try {
    await createTalentReviewCycle(formData);
    return { status: "success", message: "盘点批次创建成功", requestId: randomUUID() };
  } catch (error) {
    return { status: "error", message: error instanceof Error ? error.message : "盘点批次创建失败，请稍后重试", requestId: randomUUID() };
  }
}

export async function deleteTalentReviewCycle(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.calibrateReview);
  const cycleId = value(formData, "cycleId");
  const cycle = await prisma.talentReviewCycle.findFirst({ where: { id: cycleId, deletedAt: null } });
  if (!cycle) throw new Error("盘点批次不存在或已删除");
  await assertDepartment(user, cycle.departmentOrgNodeId, talentAbilityKeys.calibrateReview);
  if (cycle.status === "CONFIRMED") throw new Error("已确认的历史盘点批次不能删除");
  const participantIds = (await prisma.talentReviewParticipant.findMany({ where: { cycleId }, select: { id: true } })).map((item) => item.id);
  const resultCount = await prisma.talentReviewResult.count({ where: { participantId: { in: participantIds } } });
  const deletedAt = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.talentReviewDimensionResult.deleteMany({ where: { participantId: { in: participantIds } } });
    await tx.talentReviewResult.deleteMany({ where: { participantId: { in: participantIds } } });
    await tx.talentReviewParticipant.deleteMany({ where: { cycleId } });
    await tx.talentReviewCycle.update({ where: { id: cycleId }, data: { deletedAt, archivedAt: deletedAt } });
    await tx.talentActionLog.create({ data: { targetType: "TalentReviewCycle", targetId: cycleId, action: "DELETE", actorId: user.id, beforeJson: JSON.stringify(cycle), afterJson: JSON.stringify({ deletedAt, participantCount: participantIds.length, resultCount }) } });
  });
  revalidateTalentReview();
}

export async function saveTalentReviewEvaluation(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.manageReview); const participantId = value(formData, "participantId"); const participant = await prisma.talentReviewParticipant.findUnique({ where: { id: participantId } }); if (!participant) throw new Error("盘点参与人不存在"); const cycle = await prisma.talentReviewCycle.findUnique({ where: { id: participant.cycleId } }); if (!cycle || !["IN_PROGRESS", "CALIBRATING"].includes(cycle.status)) throw new Error("当前批次不能评价"); await assertParticipantScope(user, participant.orgNodeIdSnapshot, talentAbilityKeys.manageReview);
  const [dimensions, template] = await Promise.all([prisma.talentReviewDimension.findMany({ where: { templateVersionId: cycle.templateVersionId } }), prisma.talentReviewTemplateVersion.findUniqueOrThrow({ where: { id: cycle.templateVersionId } })]); const { ratings: options, thresholds, nineBoxRules: boxes } = projectReviewTemplateConfig(template); const optionByCode = new Map(options.map((row) => [row.code, row]));
  const ratings = dimensions.map((dimension) => { const ratingCode = value(formData, `rating_${dimension.id}`); const option = optionByCode.get(ratingCode); if (!option) throw new Error(`${dimension.name} 评分无效`); return { dimensionId: dimension.id, ratingCode, numericScore: option.numericScore }; }); const ratingMaxScore = Math.max(...options.map((item) => item.numericScore)); const calculated = calculateTalentReview(dimensions, ratings, thresholds, boxes, ratingMaxScore);
  await prisma.$transaction(async (tx) => { for (const rating of ratings) await tx.talentReviewDimensionResult.upsert({ where: { participantId_dimensionId: { participantId, dimensionId: rating.dimensionId } }, update: { ...rating, evaluatorId: user.id, evaluatedAt: new Date() }, create: { participantId, ...rating, evaluatorId: user.id } }); await tx.talentReviewResult.upsert({ where: { participantId }, update: { ...calculated, talentType: calculated.nineBoxCode ? boxes.find((row) => row.code === calculated.nineBoxCode)?.label ?? null : null, managerComment: String(formData.get("managerComment") ?? "").trim() || null, calculatedAt: new Date() }, create: { participantId, ...calculated, talentType: calculated.nineBoxCode ? boxes.find((row) => row.code === calculated.nineBoxCode)?.label ?? null : null, managerComment: String(formData.get("managerComment") ?? "").trim() || null } }); await tx.talentReviewParticipant.update({ where: { id: participantId }, data: { status: "EVALUATED", reviewerId: user.id } }); });
  await audit("TalentReviewParticipant", participantId, "EVALUATE", user.id, calculated); revalidatePath(`/talent/reviews/${cycle.id}`); revalidateTalentReview();
}

export async function calibrateTalentReviewResult(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.calibrateReview); const participantId = value(formData, "participantId");
  const participant = await prisma.talentReviewParticipant.findUnique({ where: { id: participantId } }); if (!participant) throw new Error("盘点参与人不存在");
  const cycle = await prisma.talentReviewCycle.findUnique({ where: { id: participant.cycleId } }); if (!cycle || !["IN_PROGRESS", "CALIBRATING"].includes(cycle.status)) throw new Error("当前批次不能校准"); await assertDepartment(user, cycle.departmentOrgNodeId, talentAbilityKeys.calibrateReview);
  const gradeCode = value(formData, "gradeCode"); const nineBoxCode = value(formData, "nineBoxCode");
  const [template, before] = await Promise.all([prisma.talentReviewTemplateVersion.findUniqueOrThrow({ where: { id: cycle.templateVersionId } }), prisma.talentReviewResult.findUnique({ where: { participantId } })]); const config = projectReviewTemplateConfig(template); const grade = config.thresholds.find((item) => item.gradeCode === gradeCode); const box = config.nineBoxRules.find((item) => item.code === nineBoxCode); if (!grade || !box || !before) throw new Error("校准目标或原始结果不存在");
  const row = await prisma.talentReviewResult.update({ where: { participantId }, data: { gradeCode, nineBoxCode, talentType: box.label, managerComment: String(formData.get("managerComment") ?? "").trim() || before.managerComment } }); await prisma.talentReviewCycle.update({ where: { id: cycle.id }, data: { status: "CALIBRATING" } }); await audit("TalentReviewResult", row.id, "CALIBRATE", user.id, { before, after: row }); revalidatePath(`/talent/reviews/${cycle.id}`); revalidateTalentReview();
}

export async function confirmTalentReviewCycle(formData: FormData) {
  const user = await requireAbility(talentAbilityKeys.calibrateReview); const cycleId = value(formData, "cycleId"); const cycle = await prisma.talentReviewCycle.findUnique({ where: { id: cycleId } }); if (!cycle || !["IN_PROGRESS", "CALIBRATING"].includes(cycle.status)) throw new Error("批次状态不能确认"); await assertDepartment(user, cycle.departmentOrgNodeId, talentAbilityKeys.calibrateReview);
  const pending = await prisma.talentReviewParticipant.count({ where: { cycleId, status: "PENDING" } }); if (pending > 0) throw new Error(`仍有 ${pending} 人未完成评价`); const now = new Date();
  await prisma.$transaction(async (tx) => { await tx.talentReviewParticipant.updateMany({ where: { cycleId }, data: { status: "CONFIRMED", confirmedById: user.id, confirmedAt: now } }); const participants = await tx.talentReviewParticipant.findMany({ where: { cycleId }, select: { id: true } }); await tx.talentReviewResult.updateMany({ where: { participantId: { in: participants.map((row) => row.id) } }, data: { confirmedAt: now } }); await tx.talentReviewCycle.update({ where: { id: cycleId }, data: { status: "CONFIRMED", confirmedAt: now } }); }); await audit("TalentReviewCycle", cycleId, "CONFIRM", user.id, { confirmedAt: now }); revalidatePath(`/talent/reviews/${cycleId}`); revalidateTalentReview();
}
