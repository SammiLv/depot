import test from "node:test";
import assert from "node:assert/strict";
import {
  PLANNING_STATUS_CANCELLED,
  PLANNING_STATUS_PLANNED,
  PLANNING_STATUS_PLANNING,
  isFormalProject,
  isPlanningRecord,
  planningStatusLabel,
  planningStatusTagClass,
} from "@/server/quarterly-work/planning-status-constants";

test("三个规划状态都有中文标签与标签样式", () => {
  assert.equal(planningStatusLabel[PLANNING_STATUS_PLANNING], "规划中");
  assert.equal(planningStatusLabel[PLANNING_STATUS_PLANNED], "已规划");
  assert.equal(planningStatusLabel[PLANNING_STATUS_CANCELLED], "已取消");
  for (const key of Object.keys(planningStatusLabel)) {
    assert.ok(planningStatusTagClass[key as keyof typeof planningStatusTagClass].length > 0);
  }
});

test("正式项目判定：仅 PLANNED 出现在项目 tab", () => {
  assert.equal(isFormalProject(PLANNING_STATUS_PLANNED), true);
  assert.equal(isFormalProject(PLANNING_STATUS_PLANNING), false);
  assert.equal(isFormalProject(PLANNING_STATUS_CANCELLED), false);
});

test("规划记录判定：三值全含（规划 tab 数据集，默认隐藏已规划由前端 pill 控制）", () => {
  assert.equal(isPlanningRecord(PLANNING_STATUS_PLANNING), true);
  assert.equal(isPlanningRecord(PLANNING_STATUS_PLANNED), true);
  assert.equal(isPlanningRecord(PLANNING_STATUS_CANCELLED), true);
  assert.equal(isPlanningRecord("UNKNOWN"), false);
});
