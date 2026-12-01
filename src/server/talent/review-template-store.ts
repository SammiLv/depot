import { randomUUID } from "node:crypto";
import type { Prisma, TalentReviewTemplateVersion } from "@prisma/client";
import { prisma } from "@/server/db/prisma";
import { readReviewTemplateConfig, validateReviewTemplateDraft, type ReviewTemplateConfig } from "./review-template-config";

export const reviewConfigConflict = "模板已被其他操作更新或发布，请刷新页面后重试";
export const emptyReviewConfig = { ratingOptionsConfig: [], gradeThresholdsConfig: [], nineBoxRulesConfig: [], configFormatVersion: 1 };

export function newReviewConfigItem(sortOrder: number) {
  const now = new Date().toISOString();
  return { id: randomUUID(), sortOrder, createdAt: now, updatedAt: now };
}

export function serializeReviewConfig(config: ReviewTemplateConfig) {
  return { ratingOptionsConfig: JSON.parse(JSON.stringify(config.ratings)) as Prisma.InputJsonValue,
    gradeThresholdsConfig: JSON.parse(JSON.stringify(config.thresholds)) as Prisma.InputJsonValue,
    nineBoxRulesConfig: JSON.parse(JSON.stringify(config.boxes)) as Prisma.InputJsonValue, configFormatVersion: 1 };
}

/** Compatibility writes only: readers always use the owning version's JSON.
 * After contraction no legacy data query is made. SQL identifiers are constants,
 * while all record values stay bound parameters. */
export async function syncLegacyReviewConfig(tx: Prisma.TransactionClient, id: string, config: ReviewTemplateConfig | null) {
  const legacy = [
    { table: "TalentRatingOption", key: "ratings" as const, fields: ["id", "code", "label", "numericScore", "sortOrder", "createdAt", "updatedAt"] },
    { table: "TalentGradeThreshold", key: "thresholds" as const, fields: ["id", "gradeCode", "label", "minScore", "maxScore", "sortOrder", "createdAt", "updatedAt"] },
    { table: "TalentNineBoxRule", key: "boxes" as const, fields: ["id", "code", "label", "potentialMin", "potentialMax", "performanceMin", "performanceMax", "colorToken", "sortOrder", "createdAt", "updatedAt"] },
  ];
  const present = await tx.$queryRawUnsafe<Array<{ name: string }>>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('TalentRatingOption','TalentGradeThreshold','TalentNineBoxRule')",
  );
  if (!present.length) return;
  if (present.length !== legacy.length) throw new Error("盘点旧结构不完整，请检查迁移状态");
  for (const { table, key, fields } of legacy) {
    await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "templateVersionId"=?`, id);
    if (config?.[key].length) {
      await tx.$executeRawUnsafe(`INSERT INTO "${table}" ("templateVersionId",${fields.map((field) => `"${field}"`).join(",")}) SELECT ?,${fields.map((field) => `json_extract(value,'$.${field}')`).join(",")} FROM json_each(?)`, id, JSON.stringify(config[key]));
    }
  }
}

/** The CAS acquires the write before reading/mutating children. Any failure rolls
 * back metadata, independent dimensions, JSON configuration and publication. */
export async function mutateReviewTemplate<T>(id: string, revision: number,
  mutate: (tx: Prisma.TransactionClient, template: TalentReviewTemplateVersion, config: ReviewTemplateConfig) => Promise<T>,
) {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.talentReviewTemplateVersion.updateMany({
      where: { id, status: "DRAFT", deletedAt: null, configRevision: revision },
      data: { configRevision: { increment: 1 } },
    });
    if (locked.count !== 1) throw new Error(reviewConfigConflict);
    const template = await tx.talentReviewTemplateVersion.findUniqueOrThrow({ where: { id } });
    const config = readReviewTemplateConfig(template);
    const result = await mutate(tx, template, config);
    // Delete is the only operation which removes the owning template entirely.
    if (await tx.talentReviewTemplateVersion.count({ where: { id } })) {
      validateReviewTemplateDraft(config);
      await tx.talentReviewTemplateVersion.update({ where: { id }, data: serializeReviewConfig(config) });
      await syncLegacyReviewConfig(tx, id, config);
    } else {
      await syncLegacyReviewConfig(tx, id, null);
    }
    return result;
  });
}
