import assert from "node:assert/strict";
import test from "node:test";
import { expectedReviewRevision, projectReviewTemplateConfig, readReviewTemplateConfig, validateReviewTemplateDraft } from "./review-template-config";

const metadata = { id: "old-id", sortOrder: 10, createdAt: 1780000000000, updatedAt: "2026-11-30T00:00:00.000Z" };
const source = { id: "historical-template", configFormatVersion: 1,
  ratingOptionsConfig: [{ ...metadata, code: "S", label: "杰出", numericScore: 5 }],
  gradeThresholdsConfig: [{ ...metadata, gradeCode: "S", label: "杰出", minScore: 0, maxScore: 30 }],
  nineBoxRulesConfig: [{ ...metadata, code: "BOX", label: "原人工配置名称", potentialMin: 0, potentialMax: 15, performanceMin: 0, performanceMax: 15, colorToken: "primary" }] };

test("历史配置投影保留旧 ID、所有字段、所属版本与时间", () => {
  const projected = projectReviewTemplateConfig(source);
  assert.equal(projected.ratings[0].id, "old-id");
  assert.equal(projected.ratings[0].templateVersionId, "historical-template");
  assert.equal(projected.ratings[0].createdAt.getTime(), metadata.createdAt);
  assert.equal(projected.nineBoxRules[0].label, "原人工配置名称");
  assert.equal(readReviewTemplateConfig(source).ratings[0].createdAt, metadata.createdAt);
});

test("草稿可以为空，但未知格式、重复代码及非数字必须拒绝", () => {
  validateReviewTemplateDraft({ ratings: [], thresholds: [], boxes: [] });
  assert.throws(() => readReviewTemplateConfig({ ...source, configFormatVersion: 2 }), /版本/);
  assert.throws(() => readReviewTemplateConfig({ ...source, ratingOptionsConfig: [...source.ratingOptionsConfig, { ...source.ratingOptionsConfig[0], id: "other" }] }), /重复/);
  assert.throws(() => readReviewTemplateConfig({ ...source, ratingOptionsConfig: [{ ...source.ratingOptionsConfig[0], numericScore: "5" }] }), /数字/);
});

test("修改时校验数值、范围与评级引用，不自动修复历史区间", () => {
  const config = readReviewTemplateConfig(source);
  assert.throws(() => validateReviewTemplateDraft({ ...config, ratings: [{ ...config.ratings[0], numericScore: -1 }] }), /大于/);
  assert.throws(() => validateReviewTemplateDraft({ ...config, thresholds: [{ ...config.thresholds[0], minScore: 31 }] }), /范围/);
  assert.throws(() => validateReviewTemplateDraft({ ...config, thresholds: [{ ...config.thresholds[0], gradeCode: "UNKNOWN" }] }), /引用/);
  assert.equal(config.thresholds[0].minScore, 0);
});

test("所有配置写入口必须带有效版本，缺失版本不能降级为最新", () => {
  const form = new FormData();
  assert.throws(() => expectedReviewRevision(form), /刷新/);
  for (const bad of ["", "-1", "1.5", "NaN"]) {
    form.set("expectedRevision", bad);
    assert.throws(() => expectedReviewRevision(form));
  }
  form.set("expectedRevision", "0");
  assert.equal(expectedReviewRevision(form), 0);
});
