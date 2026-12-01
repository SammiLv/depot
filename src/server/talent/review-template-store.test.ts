import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { prisma } from "@/server/db/prisma";
import { readReviewTemplateConfig, type ReviewTemplateConfig } from "./review-template-config";
import { mutateReviewTemplate, newReviewConfigItem, serializeReviewConfig, syncLegacyReviewConfig } from "./review-template-store";

const directory = mkdtempSync(path.join(tmpdir(), "depot-p2a-store-"));
process.env.DATABASE_URL = "file:" + path.join(directory, "test.db");
process.env.NOTIFICATION_SCHEDULER_ENABLED = "false";
const schema = JSON.parse(readFileSync("scripts/db-simplification/source-v1.json", "utf8")) as { tables: Record<string, { sql: string; indexes: string[] }> };
const db = new Database(path.join(directory, "test.db"));
for (const spec of Object.values(schema.tables)) { db.exec(spec.sql); for (const index of spec.indexes) db.exec(index); }
db.exec(readFileSync("db/prisma/migrations/20261201120000_p2a_embed_review_template_config/migration.sql", "utf8"));
db.close();
after(async () => { await prisma.$disconnect(); rmSync(directory, { recursive: true, force: true }); });

function config(): ReviewTemplateConfig {
  return { ratings: [{ ...newReviewConfigItem(10), code: "S", label: "原等级", numericScore: 5 }],
    thresholds: [{ ...newReviewConfigItem(10), gradeCode: "S", label: "原等级", minScore: 0, maxScore: 30 }], boxes: [] };
}
async function draft() {
  return prisma.$transaction(async (tx) => {
    const data = config();
    const owner = await tx.talentReviewTemplateVersion.create({ data: { ...serializeReviewConfig(data), code: randomUUID(), name: "synthetic", departmentOrgNodeId: "synthetic-dept", createdById: "synthetic-actor" } });
    await syncLegacyReviewConfig(tx, owner.id, data);
    return owner;
  });
}

test("同时编辑不同配置项只允许一份旧版本提交，刷新重试后两项均保留", async () => {
  const owner = await draft();
  const edits = await Promise.allSettled([
    mutateReviewTemplate(owner.id, 0, async (_tx, _template, value) => { value.ratings[0].label = "甲修改评级"; }),
    mutateReviewTemplate(owner.id, 0, async (_tx, _template, value) => { value.thresholds[0].label = "乙修改区间"; }),
  ]);
  assert.equal(edits.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(edits.filter((r) => r.status === "rejected").length, 1);
  const current = await prisma.talentReviewTemplateVersion.findUniqueOrThrow({ where: { id: owner.id } });
  assert.equal(current.configRevision, 1);
  await mutateReviewTemplate(owner.id, 1, async (_tx, _template, value) => {
    if (edits[0].status === "rejected") value.ratings[0].label = "甲修改评级";
    else value.thresholds[0].label = "乙修改区间";
  });
  const updated = readReviewTemplateConfig(await prisma.talentReviewTemplateVersion.findUniqueOrThrow({ where: { id: owner.id } }));
  assert.equal(updated.ratings[0].label, "甲修改评级");
  assert.equal(updated.thresholds[0].label, "乙修改区间");
});

test("发布和编辑共用版本闸，发布后再次写入必须被拒绝", async () => {
  const owner = await draft();
  await mutateReviewTemplate(owner.id, 0, async (tx) => { await tx.talentReviewTemplateVersion.update({ where: { id: owner.id }, data: { status: "ACTIVE" } }); });
  await assert.rejects(mutateReviewTemplate(owner.id, 1, async (_tx, _template, value) => { value.ratings[0].label = "禁止覆盖"; }), /刷新/);
  const current = await prisma.talentReviewTemplateVersion.findUniqueOrThrow({ where: { id: owner.id } });
  assert.equal(current.configRevision, 1);
  assert.equal(readReviewTemplateConfig(current).ratings[0].label, "原等级");
});

test("校验失败整体回滚，维度、版本和配置不会部分保存", async () => {
  const owner = await draft(), dimensionId = randomUUID();
  await assert.rejects(mutateReviewTemplate(owner.id, 0, async (tx, _template, value) => {
    await tx.talentReviewDimension.create({ data: { id: dimensionId, templateVersionId: owner.id, code: "DIM", name: "test", category: "POTENTIAL", weight: 1, maxScore: 5 } });
    value.ratings[0].numericScore = -1;
  }), /大于/);
  assert.equal(await prisma.talentReviewDimension.findUnique({ where: { id: dimensionId } }), null);
  assert.equal((await prisma.talentReviewTemplateVersion.findUniqueOrThrow({ where: { id: owner.id } })).configRevision, 0);
});

test("兼容期旧表与 JSON 同事务更新，旧 ID 和时间仍可定位", async () => {
  const owner = await draft(), original = readReviewTemplateConfig(owner).ratings[0];
  await mutateReviewTemplate(owner.id, 0, async (_tx, _template, value) => { value.ratings[0].label = "新名称"; });
  const legacy = await prisma.$queryRawUnsafe<Array<{ id: string; label: string; createdAt: string }>>("SELECT id,label,createdAt FROM TalentRatingOption WHERE templateVersionId=?", owner.id);
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].id, original.id);
  assert.equal(legacy[0].label, "新名称");
  assert.equal(new Date(legacy[0].createdAt).getTime(), new Date(original.createdAt).getTime());
});

test("草稿删除清理兼容行，不留下无法归属的旧配置", async () => {
  const owner = await draft();
  await mutateReviewTemplate(owner.id, 0, async (tx) => { await tx.talentReviewTemplateVersion.delete({ where: { id: owner.id } }); });
  const rows = await prisma.$queryRawUnsafe<Array<{ n: number }>>("SELECT count(*) AS n FROM TalentRatingOption WHERE templateVersionId=?", owner.id);
  assert.equal(Number(rows[0].n), 0);
});

test("清理三张旧表后仍可编辑，服务不依赖旧 Prisma delegate", async () => {
  const owner = await draft();
  await prisma.$executeRawUnsafe('DROP TABLE "TalentRatingOption"');
  await prisma.$executeRawUnsafe('DROP TABLE "TalentGradeThreshold"');
  await prisma.$executeRawUnsafe('DROP TABLE "TalentNineBoxRule"');
  try {
    await mutateReviewTemplate(owner.id, 0, async (_tx, _template, value) => { value.ratings[0].label = "纯内嵌"; });
    assert.equal(readReviewTemplateConfig(await prisma.talentReviewTemplateVersion.findUniqueOrThrow({ where: { id: owner.id } })).ratings[0].label, "纯内嵌");
  } finally {
    for (const name of ["TalentRatingOption", "TalentGradeThreshold", "TalentNineBoxRule"]) {
      await prisma.$executeRawUnsafe(schema.tables[name].sql);
      for (const index of schema.tables[name].indexes) await prisma.$executeRawUnsafe(index);
    }
  }
});
