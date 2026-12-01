/** Versioned template-owned configuration. Legacy item IDs remain audit IDs. */
export type ConfigTime = string | number;
type ConfigItem = { id: string; sortOrder: number; createdAt: ConfigTime; updatedAt: ConfigTime };
export type RatingConfig = ConfigItem & { code: string; label: string; numericScore: number };
export type ThresholdConfig = ConfigItem & { gradeCode: string; label: string; minScore: number; maxScore: number };
export type NineBoxConfig = ConfigItem & { code: string; label: string; potentialMin: number; potentialMax: number; performanceMin: number; performanceMax: number; colorToken: string };
export type ReviewTemplateConfig = { ratings: RatingConfig[]; thresholds: ThresholdConfig[]; boxes: NineBoxConfig[] };
export type ConfigSource = {
  id: string; configFormatVersion: number;
  ratingOptionsConfig: unknown; gradeThresholdsConfig: unknown; nineBoxRulesConfig: unknown;
};

export function configDate(value: ConfigTime) {
  const normalized = typeof value === "string" && /^\d{4}-\d\d-\d\d \d\d:/.test(value)
    ? value.replace(" ", "T") + "Z" : value;
  const date = new Date(normalized);
  if (!Number.isFinite(date.getTime())) throw new Error("盘点配置时间格式无效");
  return date;
}

function items<T extends ConfigItem>(raw: unknown, numbers: string[], strings: string[], codeKey: string): T[] {
  if (!Array.isArray(raw)) throw new Error("盘点配置必须是数组，请检查迁移结果");
  const ids = new Set<string>();
  const codes = new Set<string>();
  for (const value of raw) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("盘点配置项格式无效");
    const row = value as Record<string, unknown>;
    for (const key of ["id", ...strings]) {
      if (typeof row[key] !== "string" || !String(row[key]).trim()) throw new Error(`盘点配置 ${key} 不能为空`);
    }
    for (const key of ["sortOrder", ...numbers]) {
      if (typeof row[key] !== "number" || !Number.isFinite(row[key])) throw new Error(`盘点配置 ${key} 必须为有效数字`);
    }
    for (const key of ["createdAt", "updatedAt"]) {
      if (typeof row[key] !== "string" && typeof row[key] !== "number") throw new Error("盘点配置缺少来源时间");
      configDate(row[key] as ConfigTime);
    }
    const id = String(row.id), code = String(row[codeKey]);
    if (ids.has(id) || codes.has(code)) throw new Error("同一模板内的配置 ID 或代码不能重复");
    ids.add(id); codes.add(code);
  }
  return [...raw as T[]].sort((a, b) => a.sortOrder - b.sortOrder);
}

export function readReviewTemplateConfig(template: ConfigSource): ReviewTemplateConfig {
  if (template.configFormatVersion !== 1) throw new Error("不支持的盘点配置版本，请先完成 P2a 数据迁移");
  return {
    ratings: items<RatingConfig>(template.ratingOptionsConfig, ["numericScore"], ["code", "label"], "code"),
    thresholds: items<ThresholdConfig>(template.gradeThresholdsConfig, ["minScore", "maxScore"], ["gradeCode", "label"], "gradeCode"),
    boxes: items<NineBoxConfig>(template.nineBoxRulesConfig, ["potentialMin", "potentialMax", "performanceMin", "performanceMax"], ["code", "label", "colorToken"], "code"),
  };
}

export function validateReviewTemplateDraft(config: ReviewTemplateConfig) {
  readReviewTemplateConfig({ id: "validation", configFormatVersion: 1,
    ratingOptionsConfig: config.ratings, gradeThresholdsConfig: config.thresholds, nineBoxRulesConfig: config.boxes });
  if (config.ratings.some((row) => row.numericScore <= 0)) throw new Error("评分档分值必须大于 0");
  if (config.thresholds.some((row) => row.minScore < 0 || row.minScore > row.maxScore)) throw new Error("等级区间范围无效");
  if (config.boxes.some((row) => row.potentialMin > row.potentialMax || row.performanceMin > row.performanceMax)) throw new Error("九宫格区间范围无效");
  if (config.ratings.length && config.thresholds.some((row) => !config.ratings.some((rating) => rating.code === row.gradeCode))) {
    throw new Error("等级区间必须引用已有评分档，请先调整对应配置");
  }
}

export function projectReviewTemplateConfig(template: ConfigSource) {
  const config = readReviewTemplateConfig(template);
  const project = <T extends ConfigItem>(rows: T[]) => rows.map((row) => ({ ...row, templateVersionId: template.id,
    createdAt: configDate(row.createdAt), updatedAt: configDate(row.updatedAt) }));
  return { ratings: project(config.ratings), thresholds: project(config.thresholds), nineBoxRules: project(config.boxes) };
}

export function expectedReviewRevision(formData: FormData) {
  const raw = formData.get("expectedRevision");
  const revision = raw === null || String(raw).trim() === "" ? NaN : Number(raw);
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error("缺少有效的配置版本，请刷新页面后重试");
  return revision;
}
