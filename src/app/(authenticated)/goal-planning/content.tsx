"use client";

/**
 * 目标规划：原「产品管理」下的目标 tab 独立为一级菜单。
 * 数据仍走 getQuarterlyWorkData，与项目需求页共享查询层；页面实现独立维护。
 */
import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Button } from "@rjmart/ui";
import { Search } from "lucide-react";
import {
  Dialog,
  EmptyProjectSection,
  memberBelongsToDepartment,
  OperationLogDialog,
  plainStatusSelection,
  resolveMemberOptionsForForm,
  toggleFilterKey,
  WorkspaceFilterSelect,
  WorkspaceStatusTabs,
  type QuarterlyWorkData,
} from "@/components/quarterly-work-shared";
import {
  GoalCardGrid,
  GoalHomeCard,
  GoalListTable,
  PlanCreateForm,
  PlanDeleteForm,
  PlanEditForm,
  PlanListTable,
  ProductGoalCreateForm,
  ProductGoalDeleteForm,
  ProductGoalEditForm,
  goalStatusFilters,
  type GoalItem,
  type GoalStatusKey,
  type PlanDeleteState,
  type PlanDialogState,
  type PlanItem,
  type ProductGoalDeleteState,
  type ProductGoalDialogState,
} from "./goal-parts";
import { PLANNING_STATUS_CANCELLED, PLANNING_STATUS_PLANNED, PLANNING_STATUS_PLANNING, type PlanningStatusValue } from "@/server/quarterly-work/planning-status-constants";

type Props = { data: QuarterlyWorkData };

export function GoalPlanningContent({ data }: Props) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();

  const departmentTab = data.defaultDepartmentOrgNodeId ?? data.departments[0]?.id ?? "";
  const teamDepartmentMap = useMemo(
    () => new Map(data.teamOptions.map((team) => [team.id, team.departmentOrgNodeId])),
    [data.teamOptions],
  );

  // 规划（plan，默认）/ 目标（goal）两个 tab，与 URL panel 参数同步
  const [entityTab, setEntityTab] = useState<"goal" | "plan">(data.workspaceFilters.panel === "goal" ? "goal" : "plan");
  const [goalStatusFilter, setGoalStatusFilter] = useState<GoalStatusKey[]>([]);
  // 规划状态筛选：默认（空数组）= 规划中 + 已取消，不含已规划；「已规划」pill 手工点上后恢复展示
  const [planStatusFilter, setPlanStatusFilter] = useState<PlanningStatusValue[]>([]);
  const activeView = data.workspaceFilters.view === "list" ? "list" : "card";
  const [viewMode, setViewMode] = useState<"card" | "list">(activeView);
  useEffect(() => {
    setViewMode(activeView);
  }, [activeView]);

  const [createProductGoalDialog, setCreateProductGoalDialog] = useState(false);
  const [productGoalDialog, setProductGoalDialog] = useState<ProductGoalDialogState>(null);
  const [productGoalDeleteDialog, setProductGoalDeleteDialog] = useState<ProductGoalDeleteState>(null);
  const [createPlanDialog, setCreatePlanDialog] = useState(false);
  const [planDialog, setPlanDialog] = useState<PlanDialogState>(null);
  const [planDeleteDialog, setPlanDeleteDialog] = useState<PlanDeleteState>(null);
  const [operationLogDialog, setOperationLogDialog] = useState(false);

  const canCreateProductGoal = data.canCreate && data.permissions.canManageProductGoal;
  const canManagePlan = data.canCreate && data.permissions.canManageProjectAndValueTracking;

  const selectedDepartmentId = data.workspaceFilters.orgNodeId ?? null;
  const secondLevelTeamOptions = useMemo(
    () => data.teamOptions.filter((team) => !selectedDepartmentId || team.departmentOrgNodeId === selectedDepartmentId),
    [data.teamOptions, selectedDepartmentId],
  );
  const secondLevelTeamValue = data.workspaceFilters.teamId && data.workspaceFilters.teamId !== "all"
    ? data.workspaceFilters.teamId
    : "";
  // 部门/业务组/负责人联动：负责人选项随部门与业务组收缩
  const scopedMemberOptions = useMemo(
    () => data.memberOptions.filter((member) =>
      (!selectedDepartmentId || memberBelongsToDepartment(member, selectedDepartmentId, teamDepartmentMap))
      && (!secondLevelTeamValue || member.teamOrgNodeId === secondLevelTeamValue)
      && !member.isResigned),
    [data.memberOptions, selectedDepartmentId, secondLevelTeamValue, teamDepartmentMap],
  );

  const goalItems = useMemo(
    () => data.productGoalColumns.flatMap((column) => column.items),
    [data.productGoalColumns],
  );
  const goalCounts = useMemo(() => {
    const counts: Record<string, number> = {
      all: goalItems.length,
      IN_PROGRESS: 0,
      NOT_STARTED: 0,
      COMPLETED: 0,
      CLOSED: 0,
    };
    for (const goal of goalItems) {
      if (goal.status in counts) {
        counts[goal.status] += 1;
      }
    }
    return counts;
  }, [goalItems]);
  const visibleGoals = useMemo(() => {
    const query = data.workspaceFilters.query?.trim().toLowerCase() ?? "";
    const ownerId = data.workspaceFilters.ownerId;
    const teamId = data.workspaceFilters.teamId && data.workspaceFilters.teamId !== "all" ? data.workspaceFilters.teamId : null;
    const orgNodeId = data.workspaceFilters.orgNodeId ?? null;
    return goalItems.filter((goal) => {
      if (goalStatusFilter.length > 0 && !goalStatusFilter.includes(goal.status as GoalStatusKey)) return false;
      if (orgNodeId && goal.departmentOrgNodeId !== orgNodeId && goal.teamOrgNodeId !== orgNodeId) return false;
      if (teamId && goal.teamOrgNodeId !== teamId) return false;
      if (ownerId && goal.ownerId !== ownerId) return false;
      if (!query) return true;
      return goal.title.toLowerCase().includes(query)
        || (goal.expectedOutcome ?? "").toLowerCase().includes(query)
        || (goal.description ?? "").toLowerCase().includes(query);
    });
  }, [data.workspaceFilters.ownerId, data.workspaceFilters.query, data.workspaceFilters.teamId, data.workspaceFilters.orgNodeId, goalItems, goalStatusFilter]);

  const planItems = useMemo(() => data.planWorkspaceItems, [data.planWorkspaceItems]);
  const planCounts = useMemo(() => {
    const counts = { all: 0, PLANNING: 0, PLANNED: 0, CANCELLED: 0 };
    for (const plan of planItems) {
      if (plan.planningStatus === PLANNING_STATUS_PLANNED) {
        counts.PLANNED += 1;
      } else {
        // 「全部」= 规划中 + 已取消（默认不含已规划）
        counts.all += 1;
        if (plan.planningStatus === PLANNING_STATUS_PLANNING) counts.PLANNING += 1;
        if (plan.planningStatus === PLANNING_STATUS_CANCELLED) counts.CANCELLED += 1;
      }
    }
    return counts;
  }, [planItems]);
  const visiblePlans = useMemo(() => {
    const query = data.workspaceFilters.query?.trim().toLowerCase() ?? "";
    const ownerId = data.workspaceFilters.ownerId;
    const teamId = data.workspaceFilters.teamId && data.workspaceFilters.teamId !== "all" ? data.workspaceFilters.teamId : null;
    const orgNodeId = data.workspaceFilters.orgNodeId ?? null;
    return planItems.filter((plan) => {
      // 默认隐藏已规划；pill 选中后按选中集展示
      if (planStatusFilter.length === 0 && plan.planningStatus === PLANNING_STATUS_PLANNED) return false;
      if (planStatusFilter.length > 0 && !planStatusFilter.includes(plan.planningStatus)) return false;
      if (orgNodeId && plan.departmentOrgNodeId !== orgNodeId && plan.teamOrgNodeId !== orgNodeId) return false;
      if (teamId && plan.teamOrgNodeId !== teamId) return false;
      if (ownerId && plan.ownerId !== ownerId) return false;
      if (!query) return true;
      return plan.title.toLowerCase().includes(query)
        || (plan.expectedOutcome ?? "").toLowerCase().includes(query)
        || (plan.description ?? "").toLowerCase().includes(query);
    });
  }, [data.workspaceFilters.ownerId, data.workspaceFilters.query, data.workspaceFilters.teamId, data.workspaceFilters.orgNodeId, planItems, planStatusFilter]);

  const getMemberOptionsForForm = (preserveOwnerId?: string | null) =>
    resolveMemberOptionsForForm(data.memberOptions, departmentTab, teamDepartmentMap, preserveOwnerId);

  // 处于详情地址时继续筛选：回到普通列表地址（抽屉由 pathname 驱动自动关闭）
  const onGoalDetailRoute = pathname.startsWith("/goal-planning/goal/") || pathname.startsWith("/goal-planning/plan/");
  const pushWorkspaceUrl = (params: URLSearchParams) => {
    const base = onGoalDetailRoute ? "/goal-planning" : pathname;
    const nextQuery = params.toString();
    router.push(nextQuery ? `${base}?${nextQuery}` : base);
  };
  const updateWorkspaceFilters = (updates: Record<string, string | number | null>) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(updates)) {
      if (value === null || value === "") {
        params.delete(key);
      } else {
        params.set(key, String(value));
      }
    }
    pushWorkspaceUrl(params);
  };

  // 详情抽屉与地址栏同步：语义化链接可分享，关闭抽屉回列表无需刷新（本版 Next 与 window.history 集成，pathname 同步、不刷新页面）
  const pushDetailUrl = (url: string) => {
    window.history.pushState({ depotDetail: true }, "", url);
  };
  const openGoalDetail = (item: GoalItem) => {
    setProductGoalDialog(item);
    pushDetailUrl(`/goal-planning/goal/${item.id}`);
  };
  const openPlanDetail = (item: PlanItem) => {
    setPlanDialog(item);
    pushDetailUrl(`/goal-planning/plan/${item.id}`);
  };
  // pushState 打开的抽屉（带 depotDetail 标记）→ 回退到列表地址；直接链接进入 → 替换回列表地址
  const closeDetailDialog = () => {
    if (window.history.state?.depotDetail) {
      window.history.back();
      return;
    }
    window.history.replaceState(null, "", "/goal-planning");
    setProductGoalDialog(null);
    setPlanDialog(null);
  };
  // pathname 驱动抽屉开关：直接访问/回退/前进都由地址栏决定抽屉状态
  useEffect(() => {
    const goalMatch = pathname.match(/^\/goal-planning\/goal\/([^/]+)$/);
    if (goalMatch) {
      const goalId = decodeURIComponent(goalMatch[1]);
      const goalItem = goalItems.find((item) => item.id === goalId) ?? null;
      setProductGoalDialog(goalItem);
      setPlanDialog(null);
      return;
    }
    const planMatch = pathname.match(/^\/goal-planning\/plan\/([^/]+)$/);
    if (planMatch) {
      const planId = decodeURIComponent(planMatch[1]);
      const planItem = planItems.find((item) => item.id === planId) ?? null;
      setPlanDialog(planItem);
      setProductGoalDialog(null);
      return;
    }
    setProductGoalDialog(null);
    setPlanDialog(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  // ⌘K 快捷新建：目标 tab 新建目标，规划 tab 新建规划
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      if (entityTab === "plan") {
        if (canManagePlan) setCreatePlanDialog(true);
        return;
      }
      if (canCreateProductGoal) setCreateProductGoalDialog(true);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [canCreateProductGoal, canManagePlan, entityTab]);

  return (
    <>
      <div className="flex h-full min-h-0 flex-col bg-[#F5F7F9]">
        <header className="shrink-0 bg-white px-4 pt-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h1 className="text-2xl font-semibold leading-[36px] tracking-tight text-[#181818]">目标规划</h1>
              <p className="mt-2 text-sm leading-[22px] text-[#777777]">以产品目标为核心规划年度目标，关联项目与需求，跟踪目标达成进展</p>
            </div>
            <Button variant="ghost" size="sm" className="h-6 shrink-0 rounded px-2 text-sm text-[#181818]" onClick={() => setOperationLogDialog(true)}>
              <img src="/icons/operation-log.png" alt="" width={14} height={14} className="h-3.5 w-3.5" />
              操作日志
            </Button>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-4 text-sm">
            {data.isSystemAdmin ? (
              <WorkspaceFilterSelect
                width={228}
                searchable
                searchPlaceholder="搜索部门"
                value={data.workspaceFilters.orgNodeId ?? ""}
                onChange={(value) => updateWorkspaceFilters({ orgNodeId: value || null, teamId: "all" })}
                options={[
                  { value: "", label: "全部部门" },
                  ...data.departments.map((department) => ({ value: department.id, label: department.name })),
                ]}
              />
            ) : null}
            <WorkspaceFilterSelect
              width={228}
              searchable
              searchPlaceholder="搜索业务组"
              value={secondLevelTeamValue}
              onChange={(value) => updateWorkspaceFilters({ teamId: value || "all" })}
              options={[
                { value: "", label: "全部业务组" },
                ...secondLevelTeamOptions.map((team) => ({ value: team.id, label: team.name })),
              ]}
            />
            <WorkspaceFilterSelect
              width={112}
              value={String(data.year)}
              onChange={(value) => updateWorkspaceFilters({ year: value })}
              options={data.availableYears.map((year) => ({ value: String(year), label: String(year) }))}
            />
            <WorkspaceFilterSelect
              width={112}
              value={String(data.quarter)}
              onChange={(value) => updateWorkspaceFilters({ quarter: value })}
              options={[
                { value: "all", label: "全年" },
                ...data.availableQuarters.map((quarter) => ({ value: String(quarter), label: `Q${quarter}` })),
              ]}
            />
            <WorkspaceFilterSelect
              width={112}
              placeholderMuted
              searchable
              searchPlaceholder="搜索负责人"
              value={data.workspaceFilters.ownerId ?? ""}
              onChange={(value) => updateWorkspaceFilters({ ownerId: value || "all" })}
              options={[
                { value: "", label: "负责人" },
                ...scopedMemberOptions.map((member) => ({
                  value: member.id,
                  label: member.name,
                })),
              ]}
            />
          </div>

          <div className="mt-2 flex h-12 items-center justify-between gap-6">
            <WorkspaceStatusTabs
              value={entityTab}
              items={[
                { key: "goal", label: "目标" },
                { key: "plan", label: "规划" },
              ]}
              onChange={(value) => {
                const nextTab = value as "goal" | "plan";
                setEntityTab(nextTab);
                updateWorkspaceFilters({ panel: nextTab === "goal" ? "goal" : null });
              }}
            />
            {entityTab === "goal" ? (
            <div className="relative inline-grid h-8 grid-cols-2 rounded-[6px] bg-[#F5F5F5] p-1">
              <span
                aria-hidden
                className="pointer-events-none absolute top-1 left-1 h-6 w-[calc(50%-4px)] rounded bg-white transition-transform duration-200 ease-[cubic-bezier(0.4,0,0.2,1)]"
                style={{ transform: viewMode === "list" ? "translateX(100%)" : "translateX(0)" }}
              />
              {[
                { key: "card" as const, label: "卡片" },
                { key: "list" as const, label: "列表" },
              ].map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    setViewMode(item.key);
                    updateWorkspaceFilters({ view: item.key });
                  }}
                  className={`relative z-10 px-4 text-sm leading-6 transition-colors duration-200 ${
                    viewMode === item.key ? "text-[#3069F9]" : "text-[#181818] hover:text-[#3069F9]"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            ) : null}
          </div>
        </header>

        <div className="grid min-h-0 flex-1 grid-cols-[228px_minmax(0,1fr)] gap-4 overflow-hidden px-4 py-4">
          <aside className="flex min-h-0 flex-col overflow-hidden rounded-2xl bg-white">
            <div className="shrink-0 px-4 pb-3 pt-5">
              <h2 className="text-sm font-medium leading-[22px] text-[rgba(0,0,0,0.85)]">{entityTab === "plan" ? "规划" : "目标"}</h2>
              <form
                className="mt-2 flex h-8 shrink-0 items-center gap-2 rounded-md bg-[#F5F7F9] px-2 text-sm"
                onSubmit={(event) => {
                  event.preventDefault();
                  const formData = new FormData(event.currentTarget);
                  updateWorkspaceFilters({ q: String(formData.get("q") ?? "") || null });
                }}
              >
                <Search className="h-4 w-4 text-[#777777]" />
                <input
                  name="q"
                  defaultValue={data.workspaceFilters.query}
                  placeholder={entityTab === "plan" ? "搜索规划" : "搜索目标"}
                  className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-[#BDBDBD]"
                />
              </form>
              {(entityTab === "plan" ? canManagePlan : canCreateProductGoal) ? (
                <button
                  type="button"
                  onClick={() => (entityTab === "plan" ? setCreatePlanDialog(true) : setCreateProductGoalDialog(true))}
                  className="mt-8 flex h-10 w-full shrink-0 items-center justify-between rounded-lg border border-[#D9D9D9] bg-white px-2.5 shadow-[0px_2px_4px_0px_rgba(48,105,249,0.04)] hover:bg-[#FAFAFA]"
                >
                  <span className="inline-flex items-center gap-2">
                    <img src="/icons/add-project.png" alt="" width={16} height={16} className="h-4 w-4" />
                    <span className="text-sm text-[rgba(0,0,0,0.85)]">{entityTab === "plan" ? "新建规划" : "新建目标"}</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <kbd className="flex h-5 w-5 items-center justify-center rounded bg-[#F5F6F7] text-[11px] text-black/25">⌘</kbd>
                    <kbd className="flex h-5 w-5 items-center justify-center rounded bg-[#F5F6F7] text-[11px] text-black/25">K</kbd>
                  </span>
                </button>
              ) : null}
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden px-4 pb-4 pt-0">
              {entityTab === "plan" ? (
                ([
                  { key: "all" as const, label: "全部", count: planCounts.all },
                  { key: PLANNING_STATUS_PLANNING, label: "规划中", count: planCounts.PLANNING },
                  { key: PLANNING_STATUS_PLANNED, label: "已规划", count: planCounts.PLANNED },
                  { key: PLANNING_STATUS_CANCELLED, label: "已取消", count: planCounts.CANCELLED },
                ] as Array<{ key: "all" | PlanningStatusValue; label: string; count: number }>).map((item) => {
                  const active = item.key === "all" ? planStatusFilter.length === 0 : planStatusFilter.includes(item.key);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      data-tip={item.key === "all" ? "点击「全部」，取消选中其他状态（默认不含已规划）" : "点击 选中/反选，shift + 点击 多选"}
                      onClick={(event) => setPlanStatusFilter(item.key === "all" ? [] : event.shiftKey ? toggleFilterKey(planStatusFilter, item.key) : plainStatusSelection(planStatusFilter, item.key))}
                      className={`status-pill-tip flex h-[46px] w-full items-center rounded-xl border px-3 text-left text-sm transition focus:outline-none ${
                        active
                          ? "border-[#0655FE] bg-white font-medium text-[#3069F9] shadow-[0px_6px_16px_0px_rgba(47,107,255,0.12)]"
                          : "border-[#E5E6EB] bg-white font-normal text-[#181818] hover:border-[#3069F9]"
                      }`}
                    >
                      {item.label}（{item.count}）
                    </button>
                  );
                })
              ) : goalStatusFilters.map((item) => {
                const active = item.key === "all" ? goalStatusFilter.length === 0 : goalStatusFilter.includes(item.key);
                const count = goalCounts[item.key] ?? 0;
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-tip={item.key === "all" ? "点击「全部」，取消选中其他状态" : "点击 选中/反选，shift + 点击 多选"}
                    onClick={(event) => setGoalStatusFilter(item.key === "all" ? [] : event.shiftKey ? toggleFilterKey(goalStatusFilter, item.key) : plainStatusSelection(goalStatusFilter, item.key))}
                    className={`status-pill-tip flex h-[46px] w-full items-center rounded-xl border px-3 text-left text-sm transition focus:outline-none ${
                      active
                        ? "border-[#0655FE] bg-white font-medium text-[#3069F9] shadow-[0px_6px_16px_0px_rgba(47,107,255,0.12)]"
                        : "border-[#E5E6EB] bg-white font-normal text-[#181818] hover:border-[#3069F9]"
                    }`}
                  >
                    {item.label}（{count}）
                  </button>
                );
              })}
            </div>
          </aside>

          <section className="flex min-w-0 flex-col overflow-hidden">
            {entityTab === "plan" ? (
              visiblePlans.length ? (
                <PlanListTable
                  plans={visiblePlans}
                  canManage={canManagePlan}
                  onEdit={openPlanDetail}
                  onDelete={(plan) => setPlanDeleteDialog(plan)}
                />
              ) : (
                <div className="flex h-full min-h-0 flex-col rounded-2xl bg-white">
                  <EmptyProjectSection
                    title="暂无规划"
                    description="调整筛选条件，或新建规划开始评估。"
                    buttonLabel="新建规划"
                    canCreate={canManagePlan}
                    onCreate={() => setCreatePlanDialog(true)}
                  />
                </div>
              )
            ) : visibleGoals.length ? (
              activeView === "card" ? (
                <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
                  <GoalCardGrid>
                    {visibleGoals.map((goal) => (
                      <GoalHomeCard
                        key={goal.id}
                        goal={goal}
                        canEdit={canCreateProductGoal}
                        onEdit={() => openGoalDetail(goal)}
                        onDelete={() => setProductGoalDeleteDialog(goal)}
                      />
                    ))}
                  </GoalCardGrid>
                </div>
              ) : (
                <GoalListTable
                  goals={visibleGoals}
                  canManage={canCreateProductGoal}
                  onEdit={openGoalDetail}
                  onDelete={(goal) => setProductGoalDeleteDialog(goal)}
                />
              )
            ) : (
              <div className="flex h-full min-h-0 flex-col rounded-2xl bg-white">
                <EmptyProjectSection
                  title="暂无目标"
                  description="调整筛选条件，或新建目标开始规划。"
                  buttonLabel="新建目标"
                  canCreate={canCreateProductGoal}
                  onCreate={() => setCreateProductGoalDialog(true)}
                />
              </div>
            )}
          </section>
        </div>
      </div>

      <Dialog open={createProductGoalDialog} onClose={() => setCreateProductGoalDialog(false)} title="新增产品目标" stickyLayout>
        {createProductGoalDialog ? (
          <ProductGoalCreateForm
            data={data}
            departmentOrgNodeId={departmentTab}
            memberOptions={getMemberOptionsForForm()}
            onClose={() => setCreateProductGoalDialog(false)}
          />
        ) : null}
      </Dialog>

      <Dialog open={!!productGoalDialog} onClose={closeDetailDialog} title="编辑产品目标" stickyLayout>
        {productGoalDialog ? (
          <ProductGoalEditForm
            item={productGoalDialog}
            departmentOrgNodeId={departmentTab}
            memberOptions={getMemberOptionsForForm(productGoalDialog.ownerId)}
            onClose={closeDetailDialog}
          />
        ) : null}
      </Dialog>

      <Dialog open={!!productGoalDeleteDialog} onClose={() => setProductGoalDeleteDialog(null)} title="删除产品目标">
        {productGoalDeleteDialog ? (
          <ProductGoalDeleteForm
            item={productGoalDeleteDialog}
            onClose={() => setProductGoalDeleteDialog(null)}
          />
        ) : null}
      </Dialog>

      <Dialog open={createPlanDialog} onClose={() => setCreatePlanDialog(false)} title="新建规划" stickyLayout>
        {createPlanDialog ? (
          <PlanCreateForm
            data={data}
            departmentOrgNodeId={departmentTab}
            productGoalOptions={data.productGoalOptions}
            memberOptions={getMemberOptionsForForm()}
            onClose={() => setCreatePlanDialog(false)}
          />
        ) : null}
      </Dialog>

      <Dialog open={!!planDialog} onClose={closeDetailDialog} title="规划详情" stickyLayout>
        {planDialog ? (
          <PlanEditForm
            item={planDialog}
            departmentOrgNodeId={departmentTab}
            productGoalOptions={data.productGoalOptions}
            memberOptions={getMemberOptionsForForm(planDialog.ownerId)}
            data={data}
            onClose={closeDetailDialog}
          />
        ) : null}
      </Dialog>

      <Dialog open={!!planDeleteDialog} onClose={() => setPlanDeleteDialog(null)} title="删除规划">
        {planDeleteDialog ? (
          <PlanDeleteForm
            item={planDeleteDialog}
            onClose={() => setPlanDeleteDialog(null)}
          />
        ) : null}
      </Dialog>

      {operationLogDialog ? (
        <OperationLogDialog
          logs={data.operationLogs}
          targetTitle="全部操作日志"
          onClose={() => setOperationLogDialog(false)}
        />
      ) : null}
    </>
  );
}
