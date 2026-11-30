/**
 * 项目「规划状态」常量与共享判定。
 *
 * 语义：
 * - PLANNING 规划中：仅出现在目标规划页的规划 tab，不进入项目流程
 * - PLANNED  已规划：正式项目（规划转化 / 项目需求页直接新建 / 历史数据回填），出现在项目 tab
 * - CANCELLED 已取消：确认不做，保留在规划 tab 做记录，可重新打开
 */

export const PLANNING_STATUS_PLANNING = "PLANNING";
export const PLANNING_STATUS_PLANNED = "PLANNED";
export const PLANNING_STATUS_CANCELLED = "CANCELLED";

export const PLANNING_STATUSES = [
  PLANNING_STATUS_PLANNING,
  PLANNING_STATUS_PLANNED,
  PLANNING_STATUS_CANCELLED,
] as const;

export type PlanningStatusValue = (typeof PLANNING_STATUSES)[number];

export const planningStatusLabel: Record<PlanningStatusValue, string> = {
  [PLANNING_STATUS_PLANNING]: "规划中",
  [PLANNING_STATUS_PLANNED]: "已规划",
  [PLANNING_STATUS_CANCELLED]: "已取消",
};

/** 规划状态标签样式：规划中=进行中蓝、已规划=已上线绿、已取消=关闭红（与项目状态矩阵视觉一致） */
export const planningStatusTagClass: Record<PlanningStatusValue, string> = {
  [PLANNING_STATUS_PLANNING]: "bg-[#E8F2FF] text-[#3069F9]",
  [PLANNING_STATUS_PLANNED]: "bg-[#E8FFEA] text-[#00B42A]",
  [PLANNING_STATUS_CANCELLED]: "bg-[#FFECE8] text-[#F53F3F]",
};

/** 是否为正式项目（出现在项目 tab、计入项目侧统计）：planningStatus = PLANNED */
export function isFormalProject(planningStatus: string): boolean {
  return planningStatus === PLANNING_STATUS_PLANNED;
}

/** 是否出现在规划 tab 数据集（三值全含，由前端状态 pill 控制默认隐藏已规划） */
export function isPlanningRecord(planningStatus: string): boolean {
  return (PLANNING_STATUSES as readonly string[]).includes(planningStatus);
}
