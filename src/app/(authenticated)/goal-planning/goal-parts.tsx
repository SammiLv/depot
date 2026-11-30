"use client";

/**
 * 目标规划专属组件：目标状态筛选、卡片/列表渲染与新建/编辑/删除弹窗表单。
 * 原位于 quarterly-work/content.tsx，目标 tab 拆出为独立菜单后迁移至此。
 */
import { useMemo, useRef, useState, useEffect, type ReactNode } from "react";
import { Input as RjInput, Select as RjSelect, Textarea as RjTextarea } from "@rjmart/ui";
import { Button } from "@rjmart/ui";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { convertPlanToProject, createPlan, createProductGoal, deletePlan, deleteProductGoal, setPlanCancelled, updatePlan, updateProductGoal } from "@/server/quarterly-work/actions";
import { runServerAction } from "@/lib/run-server-action";
import { PLANNING_STATUS_CANCELLED, PLANNING_STATUS_PLANNED, PLANNING_STATUS_PLANNING, planningStatusLabel, planningStatusTagClass } from "@/server/quarterly-work/planning-status-constants";
import {
  editableProjectStatuses,
  formatDateTimeLabel,
  goalStickyActionClass,
  goalStickyActionShadow,
  goalStickyNameClass,
  goalStickyNameShadow,
  FormRow,
  ListStatusTag,
  MemberPicker,
  ProductGoalMultiPicker,
  projectStatusTagClass,
  projectTitleByStatus,
  quarterOptions,
  resolveDefaultOwnerId,
  stickyDialogFormClassName,
  StickyFormFooter,
  StickyFormScroll,
  useWorkspaceCardColumnCount,
  type MemberPickerOption,
  type ProjectStatus,
  type QuarterlyWorkData,
} from "@/components/quarterly-work-shared";

export type GoalItem = QuarterlyWorkData["productGoalColumns"][number]["items"][number];
export type ProductGoalDialogState = GoalItem | null;
export type ProductGoalDeleteState = GoalItem | null;

export const goalStatusFilters = [
  { key: "all", label: "全部" },
  { key: "IN_PROGRESS", label: "进行中" },
  { key: "NOT_STARTED", label: "未启动" },
  { key: "COMPLETED", label: "已完成" },
  { key: "CLOSED", label: "关闭" },
] as const;
export type GoalStatusFilter = (typeof goalStatusFilters)[number]["key"];
export type GoalStatusKey = Exclude<GoalStatusFilter, "all">;

export const goalCardStatusLabel: Record<ProjectStatus, string> = {
  NOT_STARTED: "未启动",
  IN_PROGRESS: "进行中",
  LAUNCHED: "已上线",
  COMPLETED: "完成",
  CLOSED: "关闭",
};
export const goalCardStatusClass: Record<ProjectStatus, string> = {
  NOT_STARTED: "bg-[#F5F5F5] text-[#777777]",
  IN_PROGRESS: "bg-[#E8F2FF] text-[#3069F9]",
  LAUNCHED: "bg-[#E8FFEA] text-[#00B42A]",
  COMPLETED: "bg-[#E8FFEA] text-[#00B42A]",
  CLOSED: "bg-[#FFECE8] text-[#F53F3F]",
};

export const goalListRowClass =
  "grid grid-cols-[minmax(160px,1.1fr)_72px_48px_minmax(160px,1.2fr)_minmax(180px,1.3fr)_72px_96px_96px_88px] gap-6";

export function ProductGoalCreateForm({
  data,
  departmentOrgNodeId,
  memberOptions,
  onClose,
}: {
  data: QuarterlyWorkData;
  departmentOrgNodeId: string;
  memberOptions: MemberPickerOption[];
  onClose: () => void;
}) {
  const yearOptions = useMemo(() => {
    const currentYear = new Date().getFullYear();
    return [currentYear, currentYear + 1, currentYear + 2];
  }, []);
  const [goalYear, setGoalYear] = useState(String(data.year));
  const [goalStatus, setGoalStatus] = useState("NOT_STARTED");

  return (
    <form action={async (fd: FormData) => {
      await runServerAction(() => createProductGoal(fd));
      onClose();
    }}>
      <input type="hidden" name="departmentOrgNodeId" value={departmentOrgNodeId} />
      <div className="space-y-4">
        <FormRow label="产品目标名称 *" align="center">
          <input
            name="title"
            required
            placeholder="请输入产品目标名称"
            className="h-10 w-full rounded-md border border-[#D9D9D9] bg-white px-3 text-sm transition-colors hover:border-[#3069F9] focus:border-[#3069F9] focus:outline-none"
          />
        </FormRow>
        <FormRow label="负责人 *" align="center">
          <MemberPicker
            name="ownerId"
            options={memberOptions}
            defaultValue={resolveDefaultOwnerId(memberOptions, data.currentUserId)}
          />
        </FormRow>
        <FormRow label="年份 *" align="center">
          <input type="hidden" name="year" value={goalYear} />
          <RjSelect
            options={yearOptions.map((year) => ({ value: String(year), label: `${year} 年` }))}
            value={goalYear}
            onChange={(v) => setGoalYear(String(v ?? String(data.year)))}
            className="w-full"
          />
        </FormRow>
        <FormRow label="产品目标描述 *">
          <RjTextarea
            name="description"
            required
            rows={3}
            placeholder="请输入产品目标描述"
            className="w-full"
          />
        </FormRow>
        <FormRow label="预期收益 *">
          <RjTextarea
            name="expectedOutcome"
            required
            rows={3}
            placeholder="请输入预期收益"
            className="w-full"
          />
        </FormRow>
        <FormRow label="产品目标状态" align="center">
          <input type="hidden" name="status" value={goalStatus} />
          <RjSelect
            options={editableProjectStatuses.map((option) => ({ value: option, label: projectTitleByStatus[option] }))}
            value={goalStatus}
            onChange={(v) => setGoalStatus(String(v ?? "NOT_STARTED"))}
            className="w-full"
          />
        </FormRow>
      </div>
      <div className="mt-6 flex justify-end gap-3">
        <Button type="button" variant="outlined" className="rounded-lg" onClick={onClose}>取消</Button>
        <Button type="submit" className="rounded-lg">
          <Plus className="h-4 w-4" />
          创建
        </Button>
      </div>
    </form>
  );
}

export function ProductGoalEditForm({
  item,
  departmentOrgNodeId,
  memberOptions,
  onClose,
}: {
  item: GoalItem;
  departmentOrgNodeId: string;
  memberOptions: MemberPickerOption[];
  onClose: () => void;
}) {
  const [errorMessage, setErrorMessage] = useState("");
  const yearOptions = useMemo(() => {
    const currentYear = new Date().getFullYear();
    return [currentYear, currentYear + 1, currentYear + 2];
  }, []);
  const [goalYear, setGoalYear] = useState(String(item.year));
  const [goalStatus, setGoalStatus] = useState(item.status);

  return (
    <form
      className={stickyDialogFormClassName}
      onSubmit={async (event) => {
      event.preventDefault();
      const formData = new FormData(event.currentTarget);
      try {
        setErrorMessage("");
        await runServerAction(() => updateProductGoal(formData));
        onClose();
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : "保存产品目标失败");
      }
    }}>
      <input type="hidden" name="productGoalId" value={item.id} />
      <input type="hidden" name="departmentOrgNodeId" value={departmentOrgNodeId} />
      <StickyFormScroll>
        <FormRow label="产品目标名称 *" align="center">
          <input
            name="title"
            required
            defaultValue={item.title}
            className="h-10 w-full rounded-md border border-[#D9D9D9] bg-white px-3 text-sm transition-colors hover:border-[#3069F9] focus:border-[#3069F9] focus:outline-none"
          />
        </FormRow>
        <FormRow label="负责人 *" align="center">
          <MemberPicker
            name="ownerId"
            options={memberOptions}
            defaultValue={resolveDefaultOwnerId(memberOptions, item.ownerId)}
          />
        </FormRow>
        <FormRow label="年份 *" align="center">
          <input type="hidden" name="year" value={goalYear} />
          <RjSelect
            options={yearOptions.map((year) => ({ value: String(year), label: `${year} 年` }))}
            value={goalYear}
            onChange={(v) => setGoalYear(String(v ?? String(item.year)))}
            className="w-full"
          />
        </FormRow>
        <FormRow label="产品目标描述 *">
          <RjTextarea
            name="description"
            required
            rows={3}
            defaultValue={item.description ?? ""}
            className="w-full"
          />
        </FormRow>
        <FormRow label="预期收益 *">
          <RjTextarea
            name="expectedOutcome"
            required
            rows={3}
            defaultValue={item.expectedOutcome ?? ""}
            className="w-full"
          />
        </FormRow>
        <FormRow label="产品目标状态" align="center">
          <input type="hidden" name="status" value={goalStatus} />
          <RjSelect
            options={editableProjectStatuses.map((option) => ({ value: option, label: projectTitleByStatus[option] }))}
            value={goalStatus}
            onChange={(v) => setGoalStatus(String(v ?? item.status) as ProjectStatus)}
            className="w-full"
          />
        </FormRow>
      </StickyFormScroll>
      <StickyFormFooter>
        {errorMessage ? (
          <div className="rounded-lg border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            {errorMessage}
          </div>
        ) : null}
        <div className="flex justify-end gap-3">
          <Button type="button" variant="outlined" className="rounded-lg" onClick={onClose}>取消</Button>
          <Button type="submit" className="rounded-lg">
            <Pencil className="h-4 w-4" />
            保存
          </Button>
        </div>
      </StickyFormFooter>
    </form>
  );
}

export function ProductGoalDeleteForm({ item, onClose }: { item: GoalItem; onClose: () => void }) {
  return (
    <form action={async (formData: FormData) => {
      await runServerAction(() => deleteProductGoal(formData));
      onClose();
    }}>
      <input type="hidden" name="productGoalId" value={item.id} />
      <div className="space-y-4">
        <p className="text-sm text-foreground">确定删除这个产品目标吗？</p>
        <div className="rounded-lg bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
          产品目标：{item.title}
          <br />
          负责人：{item.owner}
        </div>
      </div>
      <div className="mt-6 flex justify-end gap-3">
        <Button type="button" variant="outlined" className="rounded-lg" onClick={onClose}>取消</Button>
        <Button type="submit" className="rounded-lg">
          <Trash2 className="h-4 w-4" />
          删除
        </Button>
      </div>
    </form>
  );
}


export function GoalCardGrid({ children }: { children: ReactNode }) {
  const columnCount = useWorkspaceCardColumnCount();
  return (
    <div
      className="grid gap-4 py-4"
      style={{ gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))` }}
    >
      {children}
    </div>
  );
}

export function GoalHomeCard({
  goal,
  canEdit,
  onEdit,
  onDelete,
}: {
  goal: GoalItem;
  canEdit: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const outcome = goal.expectedOutcome?.trim() || "—";

  return (
    <article className="flex min-h-[225px] flex-col rounded-2xl bg-white p-4">
      <div className="flex items-start justify-between gap-2">
        <h3 className="min-w-0 flex-1 truncate text-base font-medium leading-6 text-[#181818]">{goal.title}</h3>
        {canEdit ? (
          <div className="flex h-6 shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onEdit}
              className="group flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] bg-[#FAFAFA] hover:bg-[#E8F2FF]"
              aria-label={`编辑${goal.title}`}
            >
              <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-4 w-4 group-hover:hidden" />
              <img src="/icons/edit-outlined-blue.png" alt="" width={16} height={16} className="hidden h-4 w-4 group-hover:block" />
            </button>
            <button
              type="button"
              onClick={onDelete}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] bg-[#FAFAFA] hover:bg-[#FFECE8]"
              aria-label={`删除${goal.title}`}
            >
              <img src="/icons/delete-outlined.png" alt="" width={16} height={16} className="h-4 w-4" />
            </button>
          </div>
        ) : null}
      </div>
      <span className={`mt-3 inline-flex h-5 w-fit items-center rounded-sm px-2 text-xs leading-[18px] ${goalCardStatusClass[goal.status]}`}>
        {goalCardStatusLabel[goal.status]}
      </span>
      <div className="mt-3 flex items-center gap-4">
        <div className="flex items-center gap-1">
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#0655FE] text-[8px] font-medium leading-[10px] text-white">
            {goal.owner.slice(0, 1)}
          </span>
          <span className="text-xs font-medium leading-[18px] text-[#777777]">{goal.owner}</span>
        </div>
        <div className="flex items-center gap-1">
          <img src="/icons/project-period.png" alt="" width={16} height={16} className="h-4 w-4" />
          <span className="text-xs font-medium leading-[18px] text-[#777777]">{goal.year}</span>
        </div>
      </div>
      <div className="mt-[15px] min-h-0 flex-1">
        <div className="text-sm leading-[22px] text-[#181818]">预期收益</div>
        <p className="mt-1 line-clamp-3 text-sm leading-[22px] text-[#4B4B4B]">{outcome}</p>
      </div>
    </article>
  );
}

export function GoalListTable({
  goals,
  canManage,
  onEdit,
  onDelete,
}: {
  goals: GoalItem[];
  canManage: boolean;
  onEdit: (goal: GoalItem) => void;
  onDelete: (goal: GoalItem) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pingLeft, setPingLeft] = useState(false);
  const [pingRight, setPingRight] = useState(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      const maxScroll = el.scrollWidth - el.clientWidth;
      setPingLeft(el.scrollLeft > 1);
      setPingRight(maxScroll > 1 && el.scrollLeft < maxScroll - 1);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [goals.length]);

  return (
    <div ref={scrollRef} className="h-full min-h-0 overflow-auto rounded-2xl bg-white">
      <div className={`${goalListRowClass} sticky top-0 z-20 h-11 min-w-[1244px] items-center border-b border-[#F0F0F0] bg-white text-sm leading-[22px] text-[#4B4B4B]`}>
        <div className={`sticky left-0 top-0 z-30 flex h-11 items-center overflow-visible border-b border-[#F0F0F0] bg-white pl-4 ${pingLeft ? goalStickyNameShadow : ""}`}>目标</div>
        <div>负责人</div>
        <div>年份</div>
        <div>产品目标描述</div>
        <div>预期收益</div>
        <div>状态</div>
        <div>创建时间</div>
        <div>完成时间</div>
        <div className={`sticky right-0 top-0 z-30 flex h-11 items-center justify-end overflow-visible border-b border-[#F0F0F0] bg-white pr-4 text-right ${pingRight ? goalStickyActionShadow : ""}`}>操作</div>
      </div>
      <div className="min-w-[1244px]">
        {goals.map((goal) => (
          <div key={goal.id} className={`${goalListRowClass} items-start border-b border-[#F2F3F5] bg-white py-3`}>
            <div className={`break-words text-sm font-medium leading-[22px] text-[#181818] ${goalStickyNameClass} ${pingLeft ? goalStickyNameShadow : ""}`}>{goal.title}</div>
            <div className="text-sm leading-[22px] text-[#4B4B4B]">{goal.owner}</div>
            <div className="text-sm leading-[22px] text-[#4B4B4B]">{goal.year}</div>
            <div className="whitespace-pre-wrap break-words text-sm leading-[22px] text-[#4B4B4B]">{goal.description?.trim() || "-"}</div>
            <div className="whitespace-pre-wrap break-words text-sm leading-[22px] text-[#4B4B4B]">{goal.expectedOutcome?.trim() || "-"}</div>
            <div>
              <ListStatusTag label={projectTitleByStatus[goal.status]} className={projectStatusTagClass[goal.status]} />
            </div>
            <div className="text-sm leading-[22px] text-[#4B4B4B]">{formatDateTimeLabel(goal.createdAt)}</div>
            <div className="text-sm leading-[22px] text-[#4B4B4B]">{formatDateTimeLabel(goal.completedAt)}</div>
            <div className={`flex items-center justify-end gap-3 ${goalStickyActionClass} ${pingRight ? goalStickyActionShadow : ""}`}>
              {canManage ? (
                <>
                  <button
                    type="button"
                    onClick={() => onEdit(goal)}
                    className="group flex h-[26px] w-[26px] items-center justify-center rounded hover:bg-[#E8F2FF]"
                    aria-label={`编辑${goal.title}`}
                  >
                    <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-4 w-4 group-hover:hidden" />
                    <img src="/icons/edit-outlined-blue.png" alt="" width={16} height={16} className="hidden h-4 w-4 group-hover:block" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDelete(goal)}
                    className="flex h-[26px] w-[26px] items-center justify-center rounded hover:bg-[#FFECE8]"
                    aria-label={`删除${goal.title}`}
                  >
                    <img src="/icons/delete-outlined.png" alt="" width={16} height={16} className="h-4 w-4" />
                  </button>
                </>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}


// ==================== 规划（「规划」tab） ====================
// 规划与项目同表：planningStatus = PLANNING / PLANNED / CANCELLED。
// 规划 tab 列表字段与项目需求页项目列表一致，仅「项目状态」列改为「规划状态」。

export type PlanItem = QuarterlyWorkData["planWorkspaceItems"][number];
export type PlanDialogState = PlanItem | null;
export type PlanDeleteState = PlanItem | null;

// 与项目列表同规格 10 列：名称1.2fr、所属目标0.8fr，其余固定列一致
const planListRowClass =
  "grid grid-cols-[minmax(140px,1.2fr)_minmax(100px,0.8fr)_100px_80px_72px_88px_160px_96px_96px_100px] gap-6 px-4";

function formatPlanQuarterRange(startQuarter: string | null, endQuarter: string | null) {
  if (startQuarter && endQuarter) {
    return startQuarter === endQuarter ? startQuarter : `${startQuarter} ~ ${endQuarter}`;
  }
  return startQuarter ?? endQuarter ?? "-";
}

export function PlanListTable({
  plans,
  canManage,
  onEdit,
  onDelete,
}: {
  plans: PlanItem[];
  canManage: boolean;
  onEdit: (plan: PlanItem) => void;
  onDelete: (plan: PlanItem) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pingLeft, setPingLeft] = useState(false);
  const [pingRight, setPingRight] = useState(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      const maxScroll = el.scrollWidth - el.clientWidth;
      setPingLeft(el.scrollLeft > 1);
      setPingRight(maxScroll > 1 && el.scrollLeft < maxScroll - 1);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [plans.length]);

  return (
    <div ref={scrollRef} className="h-full min-h-0 overflow-auto rounded-2xl bg-white">
      <div className={`${planListRowClass} sticky top-0 z-20 h-11 min-w-[1280px] items-center border-b border-[#F0F0F0] bg-white text-sm leading-[22px] text-[#4B4B4B]`}>
        <div className={`sticky left-0 top-0 z-30 flex h-11 items-center overflow-visible border-b border-[#F0F0F0] bg-white pl-4 ${pingLeft ? goalStickyNameShadow : ""}`}>规划名称</div>
        <div>所属目标</div>
        <div>负责人</div>
        <div className="text-right">工作量(人天)</div>
        <div>规划状态</div>
        <div>是否需要开发</div>
        <div>周期</div>
        <div>上线时间</div>
        <div>完成时间</div>
        <div className={`sticky right-0 top-0 z-30 flex h-11 items-center justify-end overflow-visible border-b border-[#F0F0F0] bg-white pr-4 text-right ${pingRight ? goalStickyActionShadow : ""}`}>操作</div>
      </div>
      <div className="min-w-[1280px]">
        {plans.map((plan) => (
          <div key={plan.id} className={`${planListRowClass} items-start border-b border-[#F2F3F5] bg-white py-3`}>
            <div className={`break-words text-sm font-medium leading-[22px] text-[#181818] ${goalStickyNameClass} ${pingLeft ? goalStickyNameShadow : ""}`}>
              <button type="button" onClick={() => onEdit(plan)} className="text-left hover:text-[#3069F9]">
                {plan.title}
              </button>
            </div>
            <div className="break-words text-sm leading-[22px] text-[#4B4B4B]">{plan.productGoalTitle ?? "-"}</div>
            <div className="text-sm leading-[22px] text-[#4B4B4B]">{plan.owner}</div>
            <div className="text-right text-sm leading-[22px] text-[#4B4B4B]">{formatPlanWorkload(plan.workloadPersonDay)}</div>
            <div>
              <ListStatusTag label={planningStatusLabel[plan.planningStatus]} className={planningStatusTagClass[plan.planningStatus]} />
            </div>
            <div>
              <ListStatusTag
                label={plan.needsDevelopment === false ? "否" : "是"}
                className={plan.needsDevelopment === false ? "bg-[#F5F5F5] text-[#777777]" : "bg-[#E8F2FF] text-[#3069F9]"}
              />
            </div>
            <div className="whitespace-nowrap text-sm leading-[22px] text-[#4B4B4B]">{formatPlanQuarterRange(plan.startQuarter, plan.endQuarter)}</div>
            <div className="text-sm leading-[22px] text-[#4B4B4B]">{formatDateTimeLabel(plan.launchedAt)}</div>
            <div className="text-sm leading-[22px] text-[#4B4B4B]">{formatDateTimeLabel(plan.completedAt)}</div>
            <div className={`flex items-center justify-end gap-3 ${goalStickyActionClass} ${pingRight ? goalStickyActionShadow : ""}`}>
              {canManage ? (
                <>
                  <button
                    type="button"
                    onClick={() => onEdit(plan)}
                    className="group flex h-[26px] w-[26px] items-center justify-center rounded hover:bg-[#E8F2FF]"
                    aria-label={`编辑${plan.title}`}
                  >
                    <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-4 w-4 group-hover:hidden" />
                    <img src="/icons/edit-outlined-blue.png" alt="" width={16} height={16} className="hidden h-4 w-4 group-hover:block" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDelete(plan)}
                    className="flex h-[26px] w-[26px] items-center justify-center rounded hover:bg-[#FFECE8]"
                    aria-label={`删除${plan.title}`}
                  >
                    <img src="/icons/delete-outlined.png" alt="" width={16} height={16} className="h-4 w-4" />
                  </button>
                </>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function formatPlanWorkload(value: number | null) {
  if (value === null || value === undefined) return "-";
  return String(Math.round(value * 10) / 10);
}

/** 规划表单字段（新建/编辑共用）：名称/所属目标/负责人/是否需要开发/周期/预估工作量/描述/预期收益 */
function PlanFormFields({
  data,
  item,
  productGoalOptions,
  memberOptions,
}: {
  data: QuarterlyWorkData;
  item: PlanItem | null;
  productGoalOptions: Array<{ id: string; title: string; year: number }>;
  memberOptions: MemberPickerOption[];
}) {
  const [needsDevValue, setNeedsDevValue] = useState(item?.needsDevelopment === false ? "false" : "true");
  const [startQuarterValue, setStartQuarterValue] = useState(item?.startQuarter ?? "");
  const [endQuarterValue, setEndQuarterValue] = useState(item?.endQuarter ?? "");
  const [workloadValue, setWorkloadValue] = useState(item?.workloadPersonDay != null ? String(item.workloadPersonDay) : "");
  const readOnly = item?.planningStatus === PLANNING_STATUS_PLANNED;
  const defaultOwnerId = item
    ? resolveDefaultOwnerId(memberOptions, item.ownerId)
    : resolveDefaultOwnerId(memberOptions, data.currentUserId);

  return (
    <div className="space-y-4">
      <FormRow label="规划名称 *" align="center">
        <input
          name="title"
          required
          defaultValue={item?.title ?? ""}
          readOnly={readOnly}
          placeholder="请输入规划名称"
          className="h-10 w-full rounded-md border border-[#D9D9D9] bg-white px-3 text-sm transition-colors hover:border-[#3069F9] focus:border-[#3069F9] focus:outline-none"
        />
      </FormRow>
      <FormRow label="所属目标 *" align="center">
        {readOnly && item ? (
          <div className="flex min-h-[40px] items-center text-sm text-[#181818]">{item.productGoalTitle ?? "-"}</div>
        ) : (
          <ProductGoalMultiPicker options={productGoalOptions} defaultSelectedIds={item?.productGoalIds ?? []} />
        )}
      </FormRow>
      <FormRow label="负责人 *" align="center">
        {readOnly && item ? (
          <div className="flex min-h-[40px] items-center text-sm text-[#181818]">{item.owner}</div>
        ) : (
          <MemberPicker name="ownerId" options={memberOptions} defaultValue={defaultOwnerId} />
        )}
      </FormRow>
      <FormRow label="是否需要开发 *" align="center">
        <input type="hidden" name="needsDevelopment" value={needsDevValue} />
        <RjSelect
          options={[
            { label: "是", value: "true" },
            { label: "否", value: "false" },
          ]}
          value={needsDevValue}
          onChange={(v) => setNeedsDevValue(String(v ?? "true"))}
          disabled={readOnly}
          className="w-full"
        />
      </FormRow>
      <FormRow label="周期 *" align="center">
        <div className="flex items-center gap-2">
          <input type="hidden" name="startQuarter" value={startQuarterValue} />
          <RjSelect
            options={quarterOptions}
            value={startQuarterValue || null}
            onChange={(v) => setStartQuarterValue(String(v ?? ""))}
            disabled={readOnly}
            placeholder="起始季度"
            className="w-full"
          />
          <span className="text-[#BDBDBD]">~</span>
          <input type="hidden" name="endQuarter" value={endQuarterValue} />
          <RjSelect
            options={quarterOptions}
            value={endQuarterValue || null}
            onChange={(v) => setEndQuarterValue(String(v ?? ""))}
            disabled={readOnly}
            placeholder="结束季度"
            className="w-full"
          />
        </div>
      </FormRow>
      <FormRow label="预估工作量（人天）" align="center">
        <RjInput
          name="workloadPersonDay"
          inputMode="decimal"
          value={workloadValue}
          onChange={(event) => setWorkloadValue(event.target.value)}
          disabled={readOnly}
          placeholder="请输入预估工作量"
          className="w-full"
        />
      </FormRow>
      <FormRow label="规划描述 *">
        <RjTextarea
          name="description"
          required
          rows={3}
          defaultValue={item?.description ?? ""}
          readOnly={readOnly}
          placeholder="请输入规划描述"
          className="w-full"
        />
      </FormRow>
      <FormRow label="预期收益 *">
        <RjTextarea
          name="expectedOutcome"
          required
          rows={3}
          defaultValue={item?.expectedOutcome ?? ""}
          readOnly={readOnly}
          placeholder="请输入预期收益"
          className="w-full"
        />
      </FormRow>
    </div>
  );
}

export function PlanCreateForm({
  data,
  departmentOrgNodeId,
  productGoalOptions,
  memberOptions,
  onClose,
}: {
  data: QuarterlyWorkData;
  departmentOrgNodeId: string;
  productGoalOptions: Array<{ id: string; title: string; year: number }>;
  memberOptions: MemberPickerOption[];
  onClose: () => void;
}) {
  const [errorMessage, setErrorMessage] = useState("");
  return (
    <form
      className={stickyDialogFormClassName}
      onSubmit={async (event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        try {
          setErrorMessage("");
          await runServerAction(() => createPlan(formData));
          onClose();
        } catch (error) {
          setErrorMessage(error instanceof Error ? error.message : "新建规划失败");
        }
      }}
    >
      <input type="hidden" name="departmentOrgNodeId" value={departmentOrgNodeId} />
      <StickyFormScroll>
        <PlanFormFields data={data} item={null} productGoalOptions={productGoalOptions} memberOptions={memberOptions} />
      </StickyFormScroll>
      <StickyFormFooter>
        {errorMessage ? (
          <div className="rounded-lg border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            {errorMessage}
          </div>
        ) : null}
        <div className="flex justify-end gap-3">
          <Button type="button" variant="outlined" className="rounded-lg" onClick={onClose}>取消</Button>
          <Button type="submit" className="rounded-lg">
            <Plus className="h-4 w-4" />
            创建
          </Button>
        </div>
      </StickyFormFooter>
    </form>
  );
}

export function PlanEditForm({
  item,
  departmentOrgNodeId,
  productGoalOptions,
  memberOptions,
  data,
  onClose,
}: {
  item: PlanItem;
  departmentOrgNodeId: string;
  productGoalOptions: Array<{ id: string; title: string; year: number }>;
  memberOptions: MemberPickerOption[];
  data: QuarterlyWorkData;
  onClose: () => void;
}) {
  const [errorMessage, setErrorMessage] = useState("");
  const isPlanning = item.planningStatus === PLANNING_STATUS_PLANNING;
  const isCancelled = item.planningStatus === PLANNING_STATUS_CANCELLED;
  const isPlanned = item.planningStatus === PLANNING_STATUS_PLANNED;
  const runPlanAction = async (action: () => Promise<void>, fallback: string) => {
    try {
      setErrorMessage("");
      await runServerAction(action);
      onClose();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : fallback);
    }
  };

  return (
    <form
      className={stickyDialogFormClassName}
      onSubmit={async (event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        await runPlanAction(() => updatePlan(formData), "保存规划失败");
      }}
    >
      <input type="hidden" name="projectId" value={item.id} />
      <input type="hidden" name="departmentOrgNodeId" value={departmentOrgNodeId} />
      <StickyFormScroll>
        {isPlanned ? (
          <div className="mb-4 rounded-lg bg-[#E8F2FF] px-3 py-2 text-xs leading-[18px] text-[#3069F9]">
            该规划已转为项目，字段已锁定。如需编辑，请到「项目需求」页操作。
          </div>
        ) : null}
        {isCancelled ? (
          <div className="mb-4 rounded-lg bg-[#FFECE8] px-3 py-2 text-xs leading-[18px] text-[#F53F3F]">
            该规划已取消。重新打开后才能编辑或转项目。
          </div>
        ) : null}
        <PlanFormFields data={data} item={item} productGoalOptions={productGoalOptions} memberOptions={memberOptions} />
      </StickyFormScroll>
      <StickyFormFooter>
        {errorMessage ? (
          <div className="rounded-lg border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            {errorMessage}
          </div>
        ) : null}
        <div className="flex justify-end gap-3">
          {isCancelled ? (
            <Button
              type="button"
              variant="outlined"
              className="rounded-lg"
              onClick={() => void runPlanAction(() => setPlanCancelled(FormDataFromEntries([["projectId", item.id], ["cancelled", "false"]])), "重新打开失败")}
            >
              重新打开
            </Button>
          ) : null}
          {isPlanning ? (
            <>
              <Button
                type="button"
                variant="outlined"
                className="rounded-lg"
                onClick={() => void runPlanAction(() => setPlanCancelled(FormDataFromEntries([["projectId", item.id], ["cancelled", "true"]])), "取消规划失败")}
              >
                取消规划
              </Button>
              <Button
                type="button"
                variant="outlined"
                className="rounded-lg border-[#00B42A] text-[#00B42A]"
                onClick={() => void runPlanAction(() => convertPlanToProject(FormDataFromEntries([["projectId", item.id]])), "转项目失败")}
              >
                转项目
              </Button>
              <Button type="submit" className="rounded-lg">
                <Pencil className="h-4 w-4" />
                保存
              </Button>
            </>
          ) : null}
          <Button type="button" variant="outlined" className="rounded-lg" onClick={onClose}>关闭</Button>
        </div>
      </StickyFormFooter>
    </form>
  );
}

/** 轻量 FormData 构造器（用于状态操作按钮，不经表单字段） */
function FormDataFromEntries(entries: Array<[string, string]>) {
  const formData = new FormData();
  for (const [key, value] of entries) {
    formData.set(key, value);
  }
  return formData;
}

export function PlanDeleteForm({ item, onClose }: { item: PlanItem; onClose: () => void }) {
  const [errorMessage, setErrorMessage] = useState("");
  return (
    <form action={async (formData: FormData) => {
      try {
        setErrorMessage("");
        await runServerAction(() => deletePlan(formData));
        onClose();
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : "删除规划失败");
      }
    }}>
      <input type="hidden" name="projectId" value={item.id} />
      <div className="space-y-4">
        <p className="text-sm text-foreground">确定删除这个规划吗？</p>
        <div className="rounded-lg bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
          规划：{item.title}
          <br />
          负责人：{item.owner}
          <br />
          规划状态：{planningStatusLabel[item.planningStatus]}
        </div>
        {errorMessage ? (
          <div className="rounded-lg border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            {errorMessage}
          </div>
        ) : null}
        <div className="flex justify-end gap-3">
          <Button type="button" variant="outlined" onClick={onClose}>取消</Button>
          <Button type="submit" className="rounded-lg bg-[#F53F3F] hover:opacity-90">
            <Trash2 className="h-4 w-4" />
            删除
          </Button>
        </div>
      </div>
    </form>
  );
}
