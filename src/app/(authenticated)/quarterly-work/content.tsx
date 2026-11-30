"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { DatePicker as RjDatePicker, DateRangePicker as RjDateRangePicker, Input as RjInput, Popover, Select as RjSelect, Textarea as RjTextarea } from "@rjmart/ui";
import { Badge, Card, Progress } from "@/components/ui-kit";
import { createProject, createQuarterlyWork, createValueTrack, backfillQuarterlyWork, deleteProject, deleteQuarterlyWork, deleteValueTrack, submitValueTrack, updateProject, updateProjectValue, updateQuarterlyWork } from "@/server/quarterly-work/actions";
import type { getQuarterlyWorkData } from "@/server/quarterly-work/quarterly-work-query";
import {
  Dialog,
  EmptyProjectSection,
  FormRow,
  ListStatusTag,
  MemberPicker,
  OperationLogDialog,
  ProductGoalMultiPicker,
  StickyFormFooter,
  StickyFormScroll,
  WorkspaceFilterSelect,
  WorkspaceStatusTabs,
  buildMemberPickerOptions,
  CREATE_MENU_OFFSET_X,
  CREATE_MENU_OFFSET_Y,
  CREATE_MENU_VIEWPORT_MARGIN,
  dropdownPanelEnterBodyClass,
  dropdownPanelEnterClass,
  editableProjectStatuses,
  formatDateTimeLabel,
  goalStickyActionClass,
  goalStickyActionShadow,
  goalStickyNameClass,
  goalStickyNameShadow,
  matchesFuzzySearch,
  memberBelongsToDepartment,
  plainStatusSelection,
  projectStatusTagClass,
  projectTitleByStatus,
  renderRequiredLabel,
  quarterOptions,
  resolveDefaultOwnerId,
  resolveMemberOptionsForForm,
  stickyDialogFormClassName,
  toggleFilterKey,
  useWorkspaceCardColumnCount,
  validateSelectedProductGoalIds,
  valueJudgementLabel,
  type MemberOption,
  type MemberPickerOption,
  type ProjectStatus,
} from "@/components/quarterly-work-shared";
import { matchesDepartmentAndTeamScope } from "@/server/quarterly-work/quarterly-work-period-filters";
import { getValueTrackingTaskDates } from "@/server/quarterly-work/value-tracking-period";
import {
  VALUE_JUDGEMENTS,
  VALUE_TRACK_STATUS_COMPLETED,
  VALUE_TRACK_STATUS_PENDING_OBSERVATION,
  VALUE_TRACK_STATUS_OBSERVING,
  VALUE_TRACK_STATUSES,
  isValueJudgement,
} from "@/server/quarterly-work/value-track-constants";
import { TASK_RESULTS } from "@/server/quarterly-work/task-result-constants";
import { DEVELOPMENT_SOURCE_EXTERNAL, DEVELOPMENT_SOURCE_HYBRID, DEVELOPMENT_SOURCE_INTERNAL, developmentSourceLabel, developmentSourceTagClass } from "@/server/quarterly-work/development-source-constants";
import { OPERATION_LOG_TARGET_TYPE_LABELS, type OperationLogTargetType } from "@/server/quarterly-work/operation-log-constants";
import { runServerAction } from "@/lib/run-server-action";
import { getServerActionErrorMessage } from "@/lib/server-action-error";
import { Plus, AlertTriangle, Pencil, X, Check, ChevronsUpDown, ChevronUp, Trash2, Search, ScrollText, ChevronDown, Eye, ArrowLeft, CalendarDays, Clock3, Target, TrendingUp, FileText, CircleCheck, Code2 } from "lucide-react";
import { Button } from "@rjmart/ui";

type Props = { data: Awaited<ReturnType<typeof getQuarterlyWorkData>> };
type BoardTab = "goal" | "project" | "board" | "value" | "log";
type ViewMode = "card" | "list";
type WorkspaceStatus = "all" | "DELAYED" | "NOT_STARTED" | "IN_PROGRESS" | "LAUNCHED" | "COMPLETED" | "CLOSED";
type ColumnStatus = Props["data"]["columns"][number]["status"];
type BoardItem = Props["data"]["columns"][number]["items"][number];
type ProjectBoardItem = Props["data"]["projectColumns"][number]["items"][number];
type ProjectWorkspaceItem = Props["data"]["projectWorkspaceItems"][number];
type ProjectWorkspaceTaskItem = ProjectWorkspaceItem["tasks"][number];
type ProjectWorkspaceValueTrackItem = ProjectWorkspaceItem["valueTracks"][number];
type TeamTab = "all" | Props["data"]["teamOptions"][number]["id"];
type DepartmentTab = Props["data"]["departments"][number]["id"];

type CreateDialogState = {
  status: ColumnStatus;
  title: string;
  projectId?: string;
} | null;

type EditDialogState = {
  item: BoardItem;
  title: string;
} | null;

type ProjectDialogState = {
  item: ProjectBoardItem;
  title: string;
} | null;

type ValueTrackDialogState = {
  track: Props["data"]["valueTrackItems"][number];
  project: ProjectWorkspaceItem | null;
} | null;
type ValueOverviewDialogState = Props["data"]["valueOverviewItems"][number] | null;
type ValueTrackDeleteState = Props["data"]["valueTrackItems"][number] | null;
type ProjectDeleteState = Props["data"]["projectColumns"][number]["items"][number] | Props["data"]["valueOverviewItems"][number] | null;
type BoardDeleteState = Props["data"]["columns"][number]["items"][number] | null;
type FormSuccessHandler = (ownerTeamOrgNodeId: Props["data"]["memberOptions"][number]["teamOrgNodeId"] | null) => void;

const columnTitleByStatus: Record<ColumnStatus, string> = {
  NOT_STARTED: "未启动",
  IN_PROGRESS: "进行中",
  DELAYED_COMPLETED: "延期",
  COMPLETED: "已完成",
  CLOSED: "关闭",
};


function valueTrackStatusClass(status: string) {
  if (status === VALUE_TRACK_STATUS_OBSERVING) return "text-[#3069F9]";
  if (status === VALUE_TRACK_STATUS_COMPLETED) return "text-[#00B42A]";
  return "text-[#181818]";
}

function emptyMetricText(value: string | null | undefined) {
  return value?.trim() ? value : "-";
}

function valueJudgementTone(value: string | null | undefined) {
  if (value === "超出预期") {
    return { box: "bg-[#F2FDF4]", text: "text-[#00B42A]" };
  }
  if (value === "已达预期") {
    return { box: "bg-[#EBFAFC]", text: "text-[#3069F9]" };
  }
  if (value === "未达预期") {
    return { box: "bg-[#FFECEB]", text: "text-[#F53F3F]" };
  }
  return { box: "bg-[#F5F6F8]", text: "text-[#3D3D3D]" };
}

const editableStatuses: ColumnStatus[] = ["NOT_STARTED", "IN_PROGRESS", "COMPLETED", "CLOSED"];
/**
 * 项目状态流转矩阵（与服务端一致）：
 * 未启动 → 任意；进行中 → 不可回未启动；已上线 → 不可回未启动/进行中；已完成/已关闭 → 终态。
 */
const PROJECT_STATUS_TRANSITION_OPTIONS: Record<ProjectStatus, ProjectStatus[]> = {
  NOT_STARTED: ["NOT_STARTED", "IN_PROGRESS", "LAUNCHED", "COMPLETED", "CLOSED"],
  IN_PROGRESS: ["IN_PROGRESS", "LAUNCHED", "COMPLETED", "CLOSED"],
  LAUNCHED: ["LAUNCHED", "COMPLETED", "CLOSED"],
  COMPLETED: ["COMPLETED"],
  CLOSED: ["CLOSED"],
};
const workspaceStatusTabs: Array<{ key: WorkspaceStatus; label: string }> = [
  { key: "all", label: "全部项目" },
  { key: "IN_PROGRESS", label: "进行中" },
  { key: "NOT_STARTED", label: "未启动" },
  { key: "LAUNCHED", label: "已上线" },
  { key: "COMPLETED", label: "已完成" },
  { key: "CLOSED", label: "关闭" },
  { key: "DELAYED", label: "延期" },
];
const workspaceEntityTabs = [
  { key: "goal", label: "目标" },
  { key: "project", label: "项目" },
  { key: "task", label: "需求" },
  { key: "value", label: "价值跟踪" },
] as const;
type WorkspaceEntityTab = (typeof workspaceEntityTabs)[number]["key"];
const projectStatusFilters = [
  { key: "all", label: "全部" },
  { key: "IN_PROGRESS", label: "进行中" },
  { key: "DELAYED", label: "延期" },
  { key: "LAUNCHED", label: "已上线" },
  { key: "NOT_STARTED", label: "未启动" },
  { key: "COMPLETED", label: "已完成" },
  { key: "CLOSED", label: "关闭" },
] as const;
const taskStatusFilters = [
  { key: "all", label: "全部" },
  { key: "IN_PROGRESS", label: "进行中" },
  { key: "DELAYED", label: "延期" },
  { key: "NOT_STARTED", label: "未启动" },
  { key: "COMPLETED", label: "已完成" },
  { key: "CLOSED", label: "关闭" },
] as const;
type TaskStatusFilter = (typeof taskStatusFilters)[number]["key"];
type TaskStatusKey = Exclude<TaskStatusFilter, "all">;
const valueStatusFilters = [
  { key: "all", label: "全部" },
  { key: "观测中", label: "观测中" },
  { key: "待观测", label: "待观测" },
  { key: "已完成", label: "已完成" },
] as const;
type ValueStatusFilter = (typeof valueStatusFilters)[number]["key"];
type ValueStatusKey = Exclude<ValueStatusFilter, "all">;
const valueJudgementFilterOptions = [
  { value: "", label: "价值判断" },
  { value: "超出预期", label: "超预期" },
  { value: "已达预期", label: "已达预期" },
  { value: "未达预期", label: "未达预期" },
];
const valueOverviewCardColumns = [
  { key: "待观测", label: "待观测", tone: "default" as const },
  { key: "观测中", label: "观测中", tone: "primary" as const },
  { key: "已完成", label: "已完成", tone: "success" as const },
] as const;

function matchesValueOverviewColumn(
  item: { valueTrackStatus: string; valueJudgement: string | null },
  columnKey: (typeof valueOverviewCardColumns)[number]["key"],
) {
  if (columnKey === "待观测") return item.valueTrackStatus === VALUE_TRACK_STATUS_PENDING_OBSERVATION;
  if (columnKey === "观测中") return item.valueTrackStatus === VALUE_TRACK_STATUS_OBSERVING;
  return item.valueTrackStatus === VALUE_TRACK_STATUS_COMPLETED;
}
const projectListGridClass =
  "grid-cols-[minmax(0,1.05fr)_minmax(0,0.78fr)_minmax(0,0.52fr)_minmax(0,0.58fr)_minmax(0,1.08fr)_minmax(0,0.46fr)_minmax(0,0.48fr)_minmax(0,0.56fr)_minmax(0,0.56fr)_minmax(88px,0.62fr)]";
// 项目列表与需求列表列宽对齐：名称列 minmax(140px,1.2fr)、所属目标/项目列 minmax(100px,0.8fr)，其余固定列一致
const projectTreeRowClass =
  "grid grid-cols-[minmax(140px,1.2fr)_minmax(100px,0.8fr)_100px_80px_72px_88px_160px_96px_96px_100px] gap-6 px-4";
const valueListRowClass =
  "grid grid-cols-[minmax(140px,1.2fr)_72px_88px_88px_minmax(140px,1.2fr)_minmax(100px,1fr)_72px_72px_72px_96px_96px] gap-6";
const taskListRowClass =
  "grid grid-cols-[minmax(140px,1.2fr)_minmax(100px,0.8fr)_100px_80px_72px_88px_160px_96px_96px_100px] gap-6";

function formatListQuarterRange(startQuarter: string | null | undefined, endQuarter: string | null | undefined) {
  if (startQuarter && endQuarter) {
    return startQuarter === endQuarter ? startQuarter : `${startQuarter}~ ${endQuarter}`;
  }
  return formatCompactQuarterRange(startQuarter, endQuarter);
}

function taskListStatusTagClass(task: ProjectWorkspaceTaskItem) {
  if (task.status === "COMPLETED") return "bg-[#E8FFEA] text-[#00B42A]";
  if (task.status === "IN_PROGRESS") return "bg-[#E8F2FF] text-[#3069F9]";
  if (task.status === "DELAYED_COMPLETED") return "bg-[#FFF7E8] text-[#FF7D00]";
  if (task.status === "CLOSED") return "bg-[#FFECE8] text-[#F53F3F]";
  return "bg-[#F5F5F5] text-[#181818]";
}

function valueTrackListStatusTagClass(status: string) {
  if (status === VALUE_TRACK_STATUS_OBSERVING) return "bg-[#E8F2FF] text-[#3069F9]";
  if (status === VALUE_TRACK_STATUS_COMPLETED) return "bg-[#E8FFEA] text-[#00B42A]";
  return "bg-[#F5F5F5] text-[#181818]";
}

function valueJudgementTagClass(value: string | null | undefined) {
  if (value === "超出预期") return "bg-[#E8FFEA] text-[#00B42A]";
  if (value === "已达预期") return "bg-[#E8F2FF] text-[#3069F9]";
  if (value === "未达预期") return "bg-[#FFECEB] text-[#F53F3F]";
  return "";
}


function BoardSearchBar({
  title,
  placeholder,
  inputValue,
  onInputChange,
  appliedQuery,
  onSearch,
  onClear,
}: {
  title: string;
  placeholder: string;
  inputValue: string;
  onInputChange: (value: string) => void;
  appliedQuery: string;
  onSearch: () => void;
  onClear: () => void;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-sm font-medium text-foreground">{title}</h3>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          onSearch();
        }}
      >
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={inputValue}
            onChange={(event) => onInputChange(event.target.value)}
            placeholder={placeholder}
            className="h-9 w-64 rounded-lg bg-muted pl-9 pr-3 text-sm focus:outline-none"
          />
        </div>
        <Button type="submit" variant="outlined" className="h-9 rounded-lg">搜索</Button>
        {appliedQuery ? (
          <button
            type="button"
            onClick={onClear}
            className="text-sm text-muted-foreground transition hover:text-foreground"
          >
            清除
          </button>
        ) : null}
      </form>
    </div>
  );
}


/** 需求弹窗改版（设计稿）：两列等宽行，列间距 16px */
function FieldRow({ children }: { children: React.ReactNode }) {
  return <div className="flex gap-4">{children}</div>;
}


/** 表单日期选择：库 DatePicker + 隐藏域，随选随写 yyyy-MM-dd 供 server action 提交 */
function FormDatePicker({ name, defaultDate }: { name: string; defaultDate?: Date | string | null }) {
  const [value, setValue] = useState(toDateInputValue(defaultDate));
  return (
    <>
      <input type="hidden" name={name} value={value} />
      <RjDatePicker
        defaultValue={defaultDate ? new Date(defaultDate) : null}
        onChange={(next) => setValue(toDateInputValue(next))}
        placeholder="选择时间"
        className="w-full"
      />
    </>
  );
}

/** 需求弹窗改版（设计稿）：标签在上（14px #181818 + 红色 *），控件在下，间距 6px */
function FieldCell({
  label,
  required = false,
  className,
  children,
}: {
  label: string;
  required?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`flex min-w-0 flex-col gap-1.5 ${className ?? ""}`}>
      <span className="flex items-center gap-[3px] text-sm leading-[22px] text-[#181818]">
        {label}
        {required ? <span className="text-[12px] font-semibold leading-[18px] text-[#F53F3F]">*</span> : null}
      </span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** 与 findEditableProject 一致：已完成/已关闭项目不可再挂需求 */
function projectAllowsNewRequirement(status: ProjectStatus): boolean {
  return status !== "COMPLETED" && status !== "CLOSED";
}

/** 与 updateProject/deleteProject 终态守卫一致：持「项目需求编辑&删除」权限时已终态项目放开编辑/删除 */
function projectAllowsEditTerminal(status: ProjectStatus, canEditTerminal = false): boolean {
  return canEditTerminal && (status === "COMPLETED" || status === "CLOSED");
}

/** 与 updateQuarterlyWork/deleteQuarterlyWork 守卫一致：已终态需求默认不可编辑/删除，持「项目需求编辑&删除」权限放开已完成/已关闭（延期完成除外） */
function workAllowsEdit(status: ProjectWorkspaceTaskItem["status"], canEditTerminal = false): boolean {
  if (status === "NOT_STARTED" || status === "IN_PROGRESS") return true;
  return canEditTerminal && (status === "COMPLETED" || status === "CLOSED");
}

function buildRequirementProjectOptions(data: Props["data"]) {
  const projectOptionById = new Map<
    string,
    { id: string; title: string; ownerId: string; expectedOutcome: string | null }
  >();
  for (const project of data.projectOptions) {
    projectOptionById.set(project.id, project);
  }
  for (const project of data.projectWorkspaceItems) {
    if (!projectAllowsNewRequirement(project.status) || projectOptionById.has(project.id)) {
      continue;
    }
    projectOptionById.set(project.id, {
      id: project.id,
      title: project.title,
      ownerId: project.ownerId,
      expectedOutcome: project.expectedOutcome,
    });
  }
  const orderedIds = new Set<string>();
  const projectPickerOptions: Array<{ id: string; label: string }> = [];
  for (const project of data.projectOptions) {
    orderedIds.add(project.id);
    projectPickerOptions.push({ id: project.id, label: project.title });
  }
  for (const project of data.projectWorkspaceItems) {
    if (!projectAllowsNewRequirement(project.status) || orderedIds.has(project.id)) {
      continue;
    }
    orderedIds.add(project.id);
    projectPickerOptions.push({ id: project.id, label: project.title });
  }
  return { projectOptionById, projectPickerOptions };
}

function ProjectPicker({
  name,
  options,
  defaultValue,
  onChange,
}: {
  name: string;
  options: Array<{ id: string; label: string }>;
  defaultValue: string;
  onChange?: (id: string) => void;
}) {
  const [selectedId, setSelectedId] = useState(defaultValue);

  useEffect(() => {
    const timer = window.setTimeout(() => setSelectedId(defaultValue), 0);
    return () => window.clearTimeout(timer);
  }, [defaultValue]);

  return (
    <>
      <input type="hidden" name={name} value={selectedId} />
      <RjSelect
        allowSearch
        clearable
        options={options.map((option) => ({ value: option.id, label: option.label }))}
        value={selectedId || null}
        onChange={(next) => {
          const nextId = String(next ?? "");
          setSelectedId(nextId);
          onChange?.(nextId);
        }}
        placeholder="搜索项目"
        className="w-full"
      />
    </>
  );
}

function QuarterlyWorkForm({
  data,
  mode,
  status,
  item,
  defaultProjectId,
  fixedProject,
  departmentOrgNodeId,
  memberOptions,
  onClose,
  onSuccess,
  stickyLayout = false,
}: {
  data: Props["data"];
  mode: "create" | "edit" | "backfill";
  status: ColumnStatus;
  item?: BoardItem;
  defaultProjectId?: string;
  /** backfill 模式：项目固定为当前已完成的开发项目，只读不可改 */
  fixedProject?: ProjectWorkspaceItem;
  departmentOrgNodeId: string;
  memberOptions: MemberPickerOption[];
  onClose: () => void;
  onSuccess: FormSuccessHandler;
  stickyLayout?: boolean;
}) {
  const statusOptions = useMemo(
    () => (mode === "backfill"
      ? (["COMPLETED", "DELAYED_COMPLETED"] as ColumnStatus[])
      : editableStatuses),
    [mode],
  );
  const { projectOptionById, projectPickerOptions } = useMemo(
    () => buildRequirementProjectOptions(data),
    [data]
  );
  const initialProjectId = item?.projectId ?? defaultProjectId ?? projectPickerOptions[0]?.id ?? "";
  const [selectedProjectId, setSelectedProjectId] = useState(initialProjectId);
  const selectedProject = mode === "backfill"
    ? fixedProject ?? null
    : selectedProjectId ? projectOptionById.get(selectedProjectId) ?? null : null;
  const [workStatus, setWorkStatus] = useState<ColumnStatus>(
    mode === "backfill"
      ? "COMPLETED"
      : item?.status ?? (editableStatuses.includes(status) ? status : "NOT_STARTED")
  );
  const [needsDevValue, setNeedsDevValue] = useState<string>(
    mode === "backfill" || item?.needsDevelopment === true
      ? "true"
      : item?.needsDevelopment === false
        ? "false"
        : ""
  );
  const [devSourceValue, setDevSourceValue] = useState(item?.developmentSource ?? "");
  const [taskResultValue, setTaskResultValue] = useState(item?.taskResult ?? "");
  const [completedAtValue, setCompletedAtValue] = useState(toDateInputValue(item?.completedAt));
  const [periodValue, setPeriodValue] = useState({
    start: toDateInputValue(item?.startDate),
    end: toDateInputValue(item?.endDate),
  });
  const workloadRequired = (mode === "backfill" || needsDevValue === "true") && workStatus === "COMPLETED";
  const [errorMessage, setErrorMessage] = useState("");
  const ownerTeamOrgNodeIdByMemberId = useMemo(
    () => new Map(data.memberOptions.map((member) => [member.id, member.teamOrgNodeId ?? null])),
    [data.memberOptions]
  );

  const submitAction = async (fd: FormData) => {
    try {
      setErrorMessage("");
      if (mode !== "backfill" && !needsDevValue) {
        setErrorMessage("请选择是否需要开发");
        return;
      }
      if (needsDevValue === "true" && !devSourceValue) {
        setErrorMessage("请选择开发方");
        return;
      }
      const workloadRaw = (fd.get("workloadPersonDay") as string | null)?.trim();
      if (workloadRequired && !workloadRaw) {
        setErrorMessage("需要开发且已完成的需求请填写工作量(人天)");
        return;
      }
      if (
        (workStatus === "COMPLETED" || mode === "backfill")
        && !String(fd.get("completedAt") ?? completedAtValue ?? "").trim()
      ) {
        setErrorMessage("需求状态为已完成时，完成时间为必填项");
        return;
      }
      const nextOwnerId = String(
        fd.get("ownerId")
          ?? item?.ownerId
          ?? selectedProject?.ownerId
          ?? data.currentUserId
          ?? memberOptions[0]?.id
          ?? ""
      );
      if (mode === "edit") {
        await runServerAction(() => updateQuarterlyWork(fd));
      } else if (mode === "backfill") {
        await runServerAction(() => backfillQuarterlyWork(fd));
      } else {
        await runServerAction(() => createQuarterlyWork(fd));
      }
      onSuccess(ownerTeamOrgNodeIdByMemberId.get(nextOwnerId) ?? null);
      onClose();
    } catch (error) {
      setErrorMessage(getServerActionErrorMessage(error, "保存需求失败，请检查后重试。"));
    }
  };

  const closedReasonRequired = workStatus === "CLOSED";
  // 需求结果为「未达标」时执行概述必填（服务端同步校验）
  const summaryRequired = closedReasonRequired || taskResultValue === "未达标";
  const showCompletedFields = workStatus === "COMPLETED" || mode === "backfill";
  /** 未启动态按设计稿不展示完成类字段（工作量/需求结果/需求执行概述），但隐藏域保留原值防止被清空 */
  const showProgressFields = workStatus !== "NOT_STARTED";

  const formFields = (
    <>
      <FieldRow>
        <FieldCell label="需求名称" required className="flex-1">
          <RjInput
            name="title"
            required
            defaultValue={item?.title ?? ""}
            placeholder="请输入需求名称"
            className="w-full"
          />
        </FieldCell>
        <FieldCell label="需求状态" required className="flex-1">
          <input type="hidden" name="status" value={workStatus} />
          <RjSelect
            options={statusOptions.map((option) => ({
              value: option,
              label: mode === "backfill" && option === "DELAYED_COMPLETED" ? "延期完成" : columnTitleByStatus[option],
            }))}
            value={workStatus}
            onChange={(v) => setWorkStatus(v as ColumnStatus)}
            className="w-full"
          />
        </FieldCell>
      </FieldRow>
      <FieldRow>
        <FieldCell label="是否需要开发" required className="flex-1">
          {mode === "backfill" ? (
            <>
              <input type="hidden" name="needsDevelopment" value="true" />
              <div className="flex h-10 w-full items-center rounded-md border border-[#D9D9D9] bg-white px-3 text-sm text-muted-foreground transition-colors hover:border-[#3069F9]">是</div>
            </>
          ) : (
            <>
              <input type="hidden" name="needsDevelopment" value={needsDevValue} />
              <RjSelect
                options={[
                  { label: "是", value: "true" },
                  { label: "否", value: "false" },
                ]}
                value={needsDevValue || null}
                onChange={(v) => setNeedsDevValue(String(v ?? ""))}
                placeholder="请选择是否需要开发"
                className="w-full"
              />
            </>
          )}
        </FieldCell>
        <FieldCell label="开发方" required className="flex-1">
          <input type="hidden" name="developmentSource" value={devSourceValue} />
          <RjSelect
            options={[
              { label: "外部开发", value: DEVELOPMENT_SOURCE_EXTERNAL },
              { label: "内部自研", value: DEVELOPMENT_SOURCE_INTERNAL },
              { label: "混合开发", value: DEVELOPMENT_SOURCE_HYBRID },
            ]}
            value={devSourceValue || null}
            onChange={(v) => setDevSourceValue(String(v ?? ""))}
            placeholder="请选择"
            disabled={needsDevValue !== "true"}
            className="w-full"
          />
        </FieldCell>
      </FieldRow>
      <FieldRow>
        <FieldCell label="所属项目" required className="flex-1">
          {mode === "backfill" ? (
            <>
              <input type="hidden" name="projectId" value={fixedProject?.id ?? ""} />
              <div className="flex min-h-[40px] w-full items-center rounded-md border border-[#D9D9D9] bg-white px-3 py-1.5 text-sm text-foreground">
                <div className="whitespace-pre-wrap break-words">{fixedProject?.title ?? "-"}</div>
              </div>
            </>
          ) : (
            <ProjectPicker
              name="projectId"
              options={projectPickerOptions}
              defaultValue={selectedProjectId}
              onChange={setSelectedProjectId}
            />
          )}
        </FieldCell>
        <FieldCell label="需求负责人" required className="flex-1">
          <MemberPicker
            name="ownerId"
            options={memberOptions}
            defaultValue={resolveDefaultOwnerId(
              memberOptions,
              item?.ownerId,
              selectedProject?.ownerId,
              data.currentUserId,
            )}
          />
        </FieldCell>
      </FieldRow>
      {/* 需求目标非必填：仅编辑时回显原值，不再自动带入项目预期收益 */}
      <input type="hidden" name="expectedOutcome" value={item?.expectedOutcome ?? ""} />
      <FieldRow>
        <FieldCell label="需求周期" required className="flex-1">
          <input type="hidden" name="startDate" value={periodValue.start} />
          <input type="hidden" name="endDate" value={periodValue.end} />
          <RjDateRangePicker
            defaultValue={item?.startDate && item?.endDate ? { from: new Date(item.startDate), to: new Date(item.endDate) } : null}
            onChange={(range) => setPeriodValue({
              start: toDateInputValue(range?.from),
              end: toDateInputValue(range?.to ?? null),
            })}
            startPlaceholder="开始时间"
            endPlaceholder="结束时间"
            className="w-full"
          />
        </FieldCell>
        {workStatus === "NOT_STARTED" ? (
          <div className="flex-1" />
        ) : (
          <FieldCell label="工作量（人天）" required={workloadRequired} className="flex-1">
            <RjInput
              name="workloadPersonDay"
              inputMode="decimal"
              defaultValue={item?.workloadPersonDay ?? ""}
              placeholder="请输入工作量"
              className="w-full"
            />
          </FieldCell>
        )}
      </FieldRow>
      {showCompletedFields ? (
        <FieldRow>
          <FieldCell label="完成时间" required className="flex-1">
            <input type="hidden" name="completedAt" value={completedAtValue} />
            <RjDatePicker
              defaultValue={item?.completedAt ? new Date(item.completedAt) : null}
              onChange={(value) => setCompletedAtValue(toDateInputValue(value))}
              placeholder="选择时间"
              className="w-full"            />
          </FieldCell>
          <FieldCell label="需求结果" className="flex-1">
            <input type="hidden" name="taskResult" value={taskResultValue} />
            <RjSelect
              options={TASK_RESULTS.map((option) => ({ value: option, label: option }))}
              value={taskResultValue || null}
              onChange={(v) => setTaskResultValue(String(v ?? ""))}
              placeholder="请选择需求结果"
              className="w-full"
            />
          </FieldCell>
        </FieldRow>
      ) : (
        <input type="hidden" name="taskResult" value={taskResultValue} />
      )}
      {!showProgressFields ? (
        <input type="hidden" name="workloadPersonDay" value={item?.workloadPersonDay ?? ""} />
      ) : null}
      {showProgressFields ? (
      <FieldCell label={closedReasonRequired ? "关闭原因" : "需求执行概述"} required={summaryRequired}>
        <RjTextarea
          name="executionSummary"
          rows={3}
          required={summaryRequired}
          defaultValue={item?.executionSummary ?? ""}
          placeholder={closedReasonRequired ? "请输入关闭原因" : "请输入需求最终执行情况的描述"}
          className="w-full"
        />
      </FieldCell>
      ) : (
        <input type="hidden" name="executionSummary" value={item?.executionSummary ?? ""} />
      )}
      <FieldCell label="需求描述">
        <RjTextarea
          name="taskDescription"
          rows={3}
          defaultValue={item?.taskDescription ?? ""}
          placeholder="请输入需求描述"
          className="w-full"
        />
      </FieldCell>
      <FieldCell label="需求目标">
        <RjTextarea
          name="description"
          defaultValue={item?.description ?? ""}
          rows={4}
          placeholder="请输入需求目标"
          className="w-full"
        />
      </FieldCell>
    </>
  );

  const errorBanner = errorMessage ? (
    <div className="rounded-lg border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive">
      {errorMessage}
    </div>
  ) : null;

  const formActions = (
    <div className="flex flex-col gap-3">
      {errorBanner}
      <div className="flex justify-end gap-3">
        <Button type="button" variant="outlined" className="rounded-lg" onClick={onClose}>取消</Button>
        <Button type="submit" className="rounded-lg">
          {mode === "backfill" ? <ScrollText className="h-4 w-4" /> : mode === "edit" ? <Pencil className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
          {mode === "backfill" ? "补录" : mode === "edit" ? "保存" : "创建"}
        </Button>
      </div>
    </div>
  );

  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        // 手动提交，避免 form action 在校验失败时也自动重置未受控字段（如需求名称）
        await submitAction(new FormData(event.currentTarget));
      }}
      className={stickyLayout ? stickyDialogFormClassName : undefined}
    >
      <input type="hidden" name="departmentOrgNodeId" value={departmentOrgNodeId} />
      {mode === "edit" ? <input type="hidden" name="workId" value={item?.id ?? ""} /> : null}
      {stickyLayout ? (
        <>
          <StickyFormScroll>{formFields}</StickyFormScroll>
          <StickyFormFooter>{formActions}</StickyFormFooter>
        </>
      ) : (
        <>
          <div className="space-y-4">{formFields}</div>
          <div className="mt-6">{formActions}</div>
        </>
      )}
    </form>
  );
}

function ProjectEditForm({
  data,
  item,
  productGoalOptions,
  departmentOrgNodeId,
  memberOptions,
  onClose,
}: {
  data: Props["data"];
  item: ProjectBoardItem;
  productGoalOptions: Array<{ id: string; title: string; year: number }>;
  departmentOrgNodeId: string;
  memberOptions: MemberPickerOption[];
  onClose: () => void;
}) {
  const [errorMessage, setErrorMessage] = useState("");
  // 保存失败时错误横幅滚动到可视区，避免长表单下用户看不到提示
  const errorBannerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (errorMessage) errorBannerRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [errorMessage]);
  // 级联完成二次确认：项目置为终态时先弹项目内确认框，确认后才真正提交
  const [pendingCascadeSubmit, setPendingCascadeSubmit] = useState<FormData | null>(null);
  const [projectStatus, setProjectStatus] = useState<ProjectStatus>(item.status);
  const [editNeedsDev, setEditNeedsDev] = useState<string>(
    item.needsDevelopment === false ? "false" : "true"
  );
  // 已上线过的项目不能再改为非开发项目
  const needsDevLocked = Boolean(item.launchedAt);
  // 状态切换为已上线/已完成时，把新出现的必填时间字段滚动到可视区域，
  // 避免字段出现在滚动区折叠线以下导致用户看不到
  const launchedAtRowRef = useRef<HTMLDivElement>(null);
  const completedAtRowRef = useRef<HTMLDivElement>(null);
  const prevProjectStatusRef = useRef(projectStatus);
  useEffect(() => {
    if (prevProjectStatusRef.current === projectStatus) return;
    prevProjectStatusRef.current = projectStatus;
    const target = projectStatus === "LAUNCHED"
      ? launchedAtRowRef.current
      : projectStatus === "COMPLETED"
        ? completedAtRowRef.current
        : null;
    target?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [projectStatus]);
  const workloadRequired = projectStatus === "LAUNCHED" || projectStatus === "COMPLETED";
  const showCompletedLaunchedAt = projectStatus === "COMPLETED" && editNeedsDev === "true";
  // 上线时间必填：改为开发项目的已完成项目，或历史已完成但缺上线时间的开发项目
  const launchedAtRequiredForCompleted = showCompletedLaunchedAt && (item.needsDevelopment !== true || !item.launchedAt);
  // 非开发项目首次变为已完成/关闭时，才把尚未完成的需求一并改状态。开发项目不回填需求完成时间。
  const cascadesCompletion = (projectStatus === "CLOSED" || (projectStatus === "COMPLETED" && editNeedsDev !== "true"))
    && projectStatus !== item.status;
  const devCompletionBlockedMessage = projectStatus === "COMPLETED" && editNeedsDev === "true" && item.openRequirementTitles.length > 0
    ? `请先完成或关闭需求后再将项目标记为已完成：${item.openRequirementTitles.slice(0, 8).map((title) => `「${title}」`).join("、")}${item.openRequirementTitles.length > 8 ? "等" : ""}`
    : null;
  const launchBlockedMessage = projectStatus === "LAUNCHED" && !item.hasCompletedRequirement
    ? "项目保存为已上线前，须至少有一条已完成的开发需求"
    : null;
  const hasTasks = item.workCount > 0;
  const taskWorkloadSum = useMemo(() => {
    if (!hasTasks) return null;
    const taskIds = new Set<string>();
    let sum = 0;
    for (const task of data.taskWorkspaceItems) {
      if (task.projectId !== item.id || taskIds.has(task.id)) continue;
      taskIds.add(task.id);
      if (task.workloadPersonDay != null) sum += task.workloadPersonDay;
    }
    for (const column of data.columns) {
      for (const work of column.items) {
        if (work.projectId !== item.id || taskIds.has(work.id)) continue;
        taskIds.add(work.id);
        if (work.workloadPersonDay != null) sum += work.workloadPersonDay;
      }
    }
    return Math.round(sum * 10) / 10;
  }, [data.columns, data.taskWorkspaceItems, hasTasks, item.id]);
  const activeDevRequirementTitles = useMemo(() => {
    const titles = new Set<string>();
    const consider = (task: { id: string; projectId: string; title: string; needsDevelopment?: boolean | null; status: string }) => {
      if (task.projectId !== item.id || task.needsDevelopment !== true || task.status === "CLOSED") return;
      titles.add(task.title);
    };
    for (const task of data.taskWorkspaceItems) consider(task);
    for (const column of data.columns) {
      for (const work of column.items) consider(work);
    }
    return [...titles].sort((left, right) => left.localeCompare(right, "zh-CN"));
  }, [data.columns, data.taskWorkspaceItems, item.id]);
  const nonDevProjectBlockedMessage = activeDevRequirementTitles.length > 0
    ? `项目下仍有 ${activeDevRequirementTitles.length} 条需开发的需求，不能改为非开发项目。请先将这些需求改为「否」或关闭。`
    : null;
  const [workloadPersonDay, setWorkloadPersonDay] = useState<string>(() => {
    if (hasTasks) {
      const computed = taskWorkloadSum ?? item.workloadPersonDay;
      return computed != null ? String(computed) : "";
    }
    if (item.workloadPersonDay !== null && item.workloadPersonDay !== undefined) return String(item.workloadPersonDay);
    return "";
  });

  const [startQuarter, setStartQuarter] = useState(item.startQuarter ?? "");
  const [endQuarter, setEndQuarter] = useState(item.endQuarter ?? "");
  // 起止季度可比（YYYY-Qn 定长字符串字典序即时间序）
  const quarterRangeInvalid = Boolean(startQuarter && endQuarter && startQuarter > endQuarter);

  const submitProjectForm = async (formData: FormData) => {
    try {
      setErrorMessage("");
      if (quarterRangeInvalid) {
        setErrorMessage("起始季度不能晚于结束季度");
        return;
      }
      if (editNeedsDev === "false" && nonDevProjectBlockedMessage) {
        setErrorMessage(nonDevProjectBlockedMessage);
        return;
      }
      if (launchedAtRequiredForCompleted && !String(formData.get("launchedAt") ?? "").trim()) {
        setErrorMessage("已完成项目改为开发项目时，请填写上线时间");
        return;
      }
      if (devCompletionBlockedMessage) {
        setErrorMessage(devCompletionBlockedMessage);
        return;
      }
      if (launchBlockedMessage) {
        setErrorMessage(launchBlockedMessage);
        return;
      }
      validateSelectedProductGoalIds(formData);
      await runServerAction(() => updateProject(formData));
      onClose();
    } catch (error) {
      setErrorMessage(getServerActionErrorMessage(
        error,
        "保存项目失败。若项目已完成价值最终确认，则不可修改上线时间。",
      ));
    }
  };

  return (
    <>
    <form
      className={stickyDialogFormClassName}
      onSubmit={async (event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        if (cascadesCompletion) {
          setPendingCascadeSubmit(formData);
          return;
        }
        await submitProjectForm(formData);
      }}
    >
      <input type="hidden" name="projectId" value={item.id} />
      <input type="hidden" name="departmentOrgNodeId" value={departmentOrgNodeId} />
      {/* 其他成本不在项目弹窗展示（价值跟踪弹窗维护），隐藏域保留原值防止被清空 */}
      <input type="hidden" name="otherCost" value={item.otherCost ?? ""} />
      <StickyFormScroll>
        <FieldRow>
          <FieldCell label="项目名称" required className="flex-1">
            <RjInput
              name="title"
              required
              defaultValue={item.title}
              placeholder="请输入项目名称"
              className="w-full"
            />
          </FieldCell>
          <FieldCell label="产品目标" required className="flex-1">
            <ProductGoalMultiPicker
              options={productGoalOptions}
              defaultSelectedIds={item.productGoalIds}
            />
          </FieldCell>
        </FieldRow>
        <FieldRow>
          <FieldCell label="需求周期" required className="flex-1">
            <div className="flex items-center gap-2">
              <input type="hidden" name="startQuarter" value={startQuarter} />
              <RjSelect
                className="min-w-0 flex-1"
                allowSearch
                options={quarterOptions}
                value={startQuarter || null}
                onChange={(next) => setStartQuarter(String(next ?? ""))}
                placeholder="开始季度"
                invalid={quarterRangeInvalid}
              />
              <span className="text-muted-foreground">~</span>
              <input type="hidden" name="endQuarter" value={endQuarter} />
              <RjSelect
                className="min-w-0 flex-1"
                allowSearch
                options={quarterOptions}
                value={endQuarter || null}
                onChange={(next) => setEndQuarter(String(next ?? ""))}
                placeholder="结束季度"
                invalid={quarterRangeInvalid}
              />
            </div>
            {quarterRangeInvalid ? (
              <p className="mt-1 text-xs text-[#F53F3F]">起始季度不能晚于结束季度</p>
            ) : null}
          </FieldCell>
          <FieldCell label="需求负责人" required className="flex-1">
            <MemberPicker
              name="ownerId"
              options={memberOptions}
              defaultValue={resolveDefaultOwnerId(memberOptions, item.ownerId)}            />
          </FieldCell>
        </FieldRow>
        <FieldRow>
          <FieldCell label="项目状态" required className="flex-1">
            <input type="hidden" name="status" value={projectStatus} />
            <RjSelect
              options={PROJECT_STATUS_TRANSITION_OPTIONS[item.status]
                .filter((option) => {
                  // 非开发项目没有「已上线」可选
                  if (option === "LAUNCHED" && editNeedsDev === "false") return false;
                  // 开发项目从「进行中」只能变更为「已上线」或「关闭」
                  if (item.status === "IN_PROGRESS" && editNeedsDev === "true" && option !== "IN_PROGRESS" && option !== "LAUNCHED" && option !== "CLOSED") return false;
                  // 开发项目须先上线，「未启动」不能直达「已完成」
                  if (item.status === "NOT_STARTED" && editNeedsDev === "true" && option === "COMPLETED") return false;
                  return true;
                })
                .map((option) => ({ value: option, label: projectTitleByStatus[option] }))}
              value={projectStatus}
              onChange={(v) => setProjectStatus(v as ProjectStatus)}
              disabled={item.status === "COMPLETED" || item.status === "CLOSED"}
              className="w-full"
            />
          </FieldCell>
          <FieldCell label="是否开发项目" required className="flex-1">
            <RjSelect
              options={[
                { label: "是", value: "true" },
                { label: "否", value: "false" },
              ]}
              value={editNeedsDev}
              onChange={(v) => {
                const next = String(v ?? "true");
                setEditNeedsDev(next);
                if (next === "false" && projectStatus === "LAUNCHED") {
                  setProjectStatus("IN_PROGRESS");
                }
              }}
              disabled={needsDevLocked}
              className="w-full"
            />
            <input type="hidden" name="needsDevelopment" value={editNeedsDev} />
            {editNeedsDev === "false" && nonDevProjectBlockedMessage ? (
              <p className="mt-1 text-xs text-destructive">{nonDevProjectBlockedMessage}</p>
            ) : null}
          </FieldCell>
        </FieldRow>
        {cascadesCompletion ? (
          <div className="flex items-start gap-2 rounded-lg bg-[#FFF7E8] px-3 py-2 text-xs leading-[18px] text-[#FF7D00]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>项目下所有未完成的需求都将被同时标记为「{projectStatus === "COMPLETED" ? "已完成" : "已关闭"}」，完成时间统一记为当前项目的完成时间。</span>
          </div>
        ) : null}
        {devCompletionBlockedMessage ? (
          <p className="text-xs text-[#F53F3F]">{devCompletionBlockedMessage}</p>
        ) : null}
        {launchBlockedMessage ? (
          <p className="text-xs text-[#F53F3F]">{launchBlockedMessage}</p>
        ) : null}
        {item.status === "COMPLETED" || item.status === "CLOSED" ? (
          <input type="hidden" name="status" value={item.status} />
        ) : null}
        {projectStatus === "COMPLETED" || projectStatus === "LAUNCHED" ? (
          <div ref={projectStatus === "LAUNCHED" ? launchedAtRowRef : completedAtRowRef}>
            <FieldRow>
              <FieldCell label={projectStatus === "LAUNCHED" ? "上线时间" : "完成时间"} required className="flex-1">
                <FormDatePicker
                  name={projectStatus === "LAUNCHED" ? "launchedAt" : "completedAt"}
                  defaultDate={projectStatus === "LAUNCHED" ? item.launchedAt : item.completedAt}
                />
              </FieldCell>
              <FieldCell label="工作量（人天）" required className="flex-1">
                {hasTasks ? (
                  <>
                    <div className="flex h-8 w-full cursor-not-allowed items-center rounded-md border border-[#E8E8E8] bg-[#F5F5F5] px-3 text-sm text-[#777777]">
                      {workloadPersonDay || "—"}
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">由下属需求工作量自动汇总，不可手动修改</p>
                  </>
                ) : (
                  <RjInput
                    name="workloadPersonDay"
                    inputMode="decimal"
                    value={workloadPersonDay}
                    onChange={(event) => setWorkloadPersonDay(event.target.value)}
                    placeholder="请输入工作量"
                    className="w-full"
                  />
                )}
              </FieldCell>
            </FieldRow>
          </div>
        ) : (
          <input type="hidden" name="workloadPersonDay" value={workloadPersonDay} />
        )}
        {showCompletedLaunchedAt ? (
          <FieldRow>
            <FieldCell label="上线时间" required={launchedAtRequiredForCompleted} className="flex-1">
              <FormDatePicker name="launchedAt" defaultDate={item.launchedAt} />
              <p className="mt-1 text-xs text-muted-foreground">作为首版完成度分界；填写后不能再改为非开发项目</p>
            </FieldCell>
            <div className="flex-1" />
          </FieldRow>
        ) : null}
        {projectStatus === "CLOSED" ? (
          <FieldCell label="关闭原因" required>
            <RjTextarea
              name="closeReason"
              rows={3}
              required
              defaultValue={item.closeReason ?? ""}
              placeholder="请输入关闭原因"
              className="w-full"
            />
          </FieldCell>
        ) : null}
        <FieldCell label="项目描述">
          <RjTextarea
            name="description"
            rows={3}
            defaultValue={item.description ?? ""}
            placeholder="请输入项目描述"
            className="w-full"
          />
        </FieldCell>
        <FieldCell label="预期收益">
          <RjTextarea
            name="expectedOutcome"
            rows={3}
            defaultValue={item.expectedOutcome ?? ""}
            placeholder="请输入项目预期收益"
            className="w-full"
          />
        </FieldCell>
</StickyFormScroll>
      <StickyFormFooter>
        <div className="rounded-lg bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
          开发项目须先完成或关闭全部需求后才能标记为已完成，且不会改写需求的完成时间。非开发项目变更为已完成或关闭时，只更新尚未完成的需求。
        </div>
        {errorMessage ? (
          <div ref={errorBannerRef} className="rounded-lg border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive">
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
      <Dialog
        open={!!pendingCascadeSubmit}
        onClose={() => setPendingCascadeSubmit(null)}
        title="确认完成项目"
        size="sm"
      >
        <div className="px-5 pb-1 text-sm leading-6 text-foreground">
          项目下所有未完成的需求都将被同时标记为「{projectStatus === "COMPLETED" ? "已完成" : "已关闭"}」，完成时间统一记为当前项目的完成时间。是否继续？
        </div>
        <div className="flex justify-end gap-3 px-5 pb-4">
          <Button type="button" variant="outlined" className="rounded-lg" onClick={() => setPendingCascadeSubmit(null)}>
            取消
          </Button>
          <Button
            type="button"
            className="rounded-lg"
            onClick={() => {
              const formData = pendingCascadeSubmit;
              setPendingCascadeSubmit(null);
              if (formData) void submitProjectForm(formData);
            }}
          >
            确认
          </Button>
        </div>
      </Dialog>
    </>
  );
}

function ProjectCreateForm({
  data,
  productGoalOptions,
  departmentOrgNodeId,
  memberOptions,
  defaultStatus,
  defaultProductGoalIds,
  onClose,
}: {
  data: Props["data"];
  productGoalOptions: Array<{ id: string; title: string; year: number }>;
  departmentOrgNodeId: string;
  memberOptions: MemberPickerOption[];
  defaultStatus?: ProjectStatus;
  defaultProductGoalIds?: string[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [errorMessage, setErrorMessage] = useState("");
  const [createProjectStatus, setCreateProjectStatus] = useState<ProjectStatus>(defaultStatus ?? "NOT_STARTED");
  const [createNeedsDev, setCreateNeedsDev] = useState<string>("");
  // 状态切换为已上线/已完成时，把新出现的必填时间字段滚动到可视区域
  const launchedAtRowRef = useRef<HTMLDivElement>(null);
  const completedAtRowRef = useRef<HTMLDivElement>(null);
  const prevCreateProjectStatusRef = useRef(createProjectStatus);
  useEffect(() => {
    if (prevCreateProjectStatusRef.current === createProjectStatus) return;
    prevCreateProjectStatusRef.current = createProjectStatus;
    const target = createProjectStatus === "LAUNCHED"
      ? launchedAtRowRef.current
      : createProjectStatus === "COMPLETED"
        ? completedAtRowRef.current
        : null;
    target?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [createProjectStatus]);
  const createWorkloadRequired = createProjectStatus === "LAUNCHED" || createProjectStatus === "COMPLETED";
  // 只有明确选择「是」开发项目时才可上线；未选择或「否」都不可选「已上线」；开发项目不能直接「已完成」（须先上线）
  const createStatusOptions = editableProjectStatuses
    .filter((status) => createNeedsDev === "true" || status !== "LAUNCHED")
    .filter((status) => createNeedsDev !== "true" || status !== "COMPLETED");

  const [startQuarter, setStartQuarter] = useState("");
  const [endQuarter, setEndQuarter] = useState("");
  // 起止季度可比（YYYY-Qn 定长字符串字典序即时间序）
  const quarterRangeInvalid = Boolean(startQuarter && endQuarter && startQuarter > endQuarter);

  const validateQuarterRange = (formData: FormData) => {
    const startQuarter = String(formData.get("startQuarter") ?? "").trim();
    const endQuarter = String(formData.get("endQuarter") ?? "").trim();
    if (!startQuarter) {
      throw new Error("起始季度为必填项");
    }
    if (!endQuarter) {
      throw new Error("结束季度为必填项");
    }
    const [startYear, startQ] = startQuarter.split("-Q");
    const [endYear, endQ] = endQuarter.split("-Q");
    const startValue = Number(startYear) * 10 + Number(startQ);
    const endValue = Number(endYear) * 10 + Number(endQ);
    if (startValue > endValue) {
      throw new Error("起始季度不能晚于结束季度");
    }
  };

  return (
    <form
      className={stickyDialogFormClassName}
      onSubmit={async (event) => {
      event.preventDefault();
      const formData = new FormData(event.currentTarget);
      try {
        setErrorMessage("");
        validateQuarterRange(formData);
        validateSelectedProductGoalIds(formData);
        const status = String(formData.get("status") ?? "");
        const needsDevelopment = String(formData.get("needsDevelopment") ?? "");
        if (status === "COMPLETED" && needsDevelopment === "true") {
          setErrorMessage("开发项目不能直接创建为已完成，请先登记至少一条需开发需求后再标记完成");
          return;
        }
        if (status === "LAUNCHED") {
          setErrorMessage("项目保存为已上线前，须至少有一条已完成的需求");
          return;
        }
        await runServerAction(() => createProject(formData));
        router.refresh();
        onClose();
      } catch (error) {
        setErrorMessage(getServerActionErrorMessage(error, "创建项目失败，请检查后重试"));
      }
    }}>
      <input type="hidden" name="departmentOrgNodeId" value={departmentOrgNodeId} />
      <StickyFormScroll>
        <FieldRow>
          <FieldCell label="项目名称" required className="flex-1">
            <RjInput
              name="title"
              required
              placeholder="请输入项目名称"
              className="w-full"
            />
          </FieldCell>
          <FieldCell label="产品目标" required className="flex-1">
            <ProductGoalMultiPicker
              options={productGoalOptions}
              defaultSelectedIds={defaultProductGoalIds ?? []}
            />
          </FieldCell>
        </FieldRow>
        <FieldRow>
          <FieldCell label="需求周期" required className="flex-1">
            <div className="flex items-center gap-2">
              <input type="hidden" name="startQuarter" value={startQuarter} />
              <RjSelect
                className="min-w-0 flex-1"
                allowSearch
                options={quarterOptions}
                value={startQuarter || null}
                onChange={(next) => setStartQuarter(String(next ?? ""))}
                placeholder="开始季度"
                invalid={quarterRangeInvalid}
              />
              <span className="text-muted-foreground">~</span>
              <input type="hidden" name="endQuarter" value={endQuarter} />
              <RjSelect
                className="min-w-0 flex-1"
                allowSearch
                options={quarterOptions}
                value={endQuarter || null}
                onChange={(next) => setEndQuarter(String(next ?? ""))}
                placeholder="结束季度"
                invalid={quarterRangeInvalid}
              />
            </div>
            {quarterRangeInvalid ? (
              <p className="mt-1 text-xs text-[#F53F3F]">起始季度不能晚于结束季度</p>
            ) : null}
          </FieldCell>
          <FieldCell label="需求负责人" required className="flex-1">
            <MemberPicker
              name="ownerId"
              options={memberOptions}
              defaultValue={resolveDefaultOwnerId(memberOptions, data.currentUserId)}
            />
          </FieldCell>
        </FieldRow>
        <FieldRow>
          <FieldCell label="项目状态" required className="flex-1">
            <input type="hidden" name="status" value={createProjectStatus} />
            <RjSelect
              options={createStatusOptions.map((option) => ({ value: option, label: projectTitleByStatus[option] }))}
              value={createProjectStatus}
              onChange={(v) => setCreateProjectStatus(v as ProjectStatus)}
              className="w-full"
            />
          </FieldCell>
          <FieldCell label="是否开发项目" required className="flex-1">
            <RjSelect
              options={[
                { label: "是", value: "true" },
                { label: "否", value: "false" },
              ]}
              value={createNeedsDev || null}
              onChange={(v) => {
                const next = String(v ?? "");
                setCreateNeedsDev(next);
                if (next === "false" && createProjectStatus === "LAUNCHED") {
                  setCreateProjectStatus("NOT_STARTED");
                }
                // 开发项目不能直接「已完成」，切换时清掉已选值
                if (next === "true" && createProjectStatus === "COMPLETED") {
                  setCreateProjectStatus("NOT_STARTED");
                }
              }}
              placeholder="请选择"
              className="w-full"
            />
            <input type="hidden" name="needsDevelopment" value={createNeedsDev} />
          </FieldCell>
        </FieldRow>
        {createProjectStatus === "COMPLETED" && createNeedsDev === "true" ? (
          <p className="text-xs text-[#F53F3F]">开发项目不能直接创建为已完成，请先登记至少一条需开发需求后再标记完成</p>
        ) : null}
        {createProjectStatus === "LAUNCHED" ? (
          <p className="text-xs text-[#F53F3F]">项目保存为已上线前，须至少有一条已完成的开发需求</p>
        ) : null}
        {createProjectStatus === "COMPLETED" || createProjectStatus === "LAUNCHED" ? (
          <div ref={createProjectStatus === "LAUNCHED" ? launchedAtRowRef : completedAtRowRef}>
            <FieldRow>
              <FieldCell label={createProjectStatus === "LAUNCHED" ? "上线时间" : "完成时间"} required className="flex-1">
                <FormDatePicker name={createProjectStatus === "LAUNCHED" ? "launchedAt" : "completedAt"} />
              </FieldCell>
              <FieldCell label="工作量（人天）" required className="flex-1">
                <RjInput
                  name="workloadPersonDay"
                  inputMode="decimal"
                  placeholder="请输入工作量"
                  className="w-full"
                />
              </FieldCell>
            </FieldRow>
          </div>
        ) : null}
        {createProjectStatus === "CLOSED" ? (
          <FieldCell label="关闭原因" required>
            <RjTextarea
              name="closeReason"
              rows={3}
              required
              placeholder="请输入关闭原因"
              className="w-full"
            />
          </FieldCell>
        ) : null}
        <FieldCell label="项目描述" required>
          <RjTextarea
            name="description"
            required
            rows={3}
            placeholder="请输入项目描述"
            className="w-full"
          />
        </FieldCell>
        <FieldCell label="预期收益" required>
          <RjTextarea
            name="expectedOutcome"
            required
            rows={3}
            placeholder="请输入项目预期收益"
            className="w-full"
          />
        </FieldCell>
</StickyFormScroll>      <StickyFormFooter>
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

function formatDateOnlyLabel(value: Date | string | null | undefined) {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function formatTrackedAtLabel(value: Date | string | null | undefined) {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}


function toDateInputValue(value: Date | string | null | undefined) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatQuarterRange(startQuarter: string | null | undefined, endQuarter: string | null | undefined) {
  if (startQuarter && endQuarter) {
    return `${startQuarter} ~ ${endQuarter}`;
  }
  if (startQuarter) {
    return `${startQuarter} 起`;
  }
  if (endQuarter) {
    return endQuarter;
  }
  return "—";
}

function formatCompactQuarterRange(startQuarter: string | null | undefined, endQuarter: string | null | undefined) {
  if (startQuarter && endQuarter) {
    return startQuarter === endQuarter ? startQuarter : `${startQuarter}~${endQuarter}`;
  }

  if (startQuarter) {
    return `${startQuarter} 起`;
  }
  if (endQuarter) {
    return endQuarter;
  }
  return "—";
}

function ProjectQuarterRangeLabel({
  startQuarter,
  endQuarter,
}: {
  startQuarter: string | null;
  endQuarter: string | null;
}) {
  if (startQuarter && endQuarter) {
    return (
      <div className="min-w-0 leading-snug text-muted-foreground">
        <div className="break-words">{startQuarter}</div>
        <div className="break-words">~ {endQuarter}</div>
      </div>
    );
  }
  return <div className="min-w-0 break-words text-muted-foreground">{formatQuarterRange(startQuarter, endQuarter)}</div>;
}

// 需求周期展示：优先精确日期（短格式 9月1日 ~ 9月30日），老数据退到月份
function formatTaskPeriodText(item: {
  startDate?: Date | string | null;
  endDate?: Date | string | null;
  startMonth?: number | null;
  endMonth?: number | null;
}) {
  const start = item.startDate ? new Date(item.startDate) : null;
  const end = item.endDate ? new Date(item.endDate) : null;
  const startValid = start && !Number.isNaN(start.getTime());
  const endValid = end && !Number.isNaN(end.getTime());
  if (startValid && endValid) {
    const startText = `${start.getMonth() + 1}月${start.getDate()}日`;
    const endText = `${end.getMonth() + 1}月${end.getDate()}日`;
    return startText === endText ? startText : `${startText} ~ ${endText}`;
  }
  if (startValid) return `${start.getMonth() + 1}月${start.getDate()}日起`;
  if (endValid) return `${end.getMonth() + 1}月${end.getDate()}日前`;
  const { startMonth, endMonth } = item;
  if (startMonth && endMonth) {
    return startMonth === endMonth ? `${startMonth}月` : `${startMonth}月 ~ ${endMonth}月`;
  }
  if (startMonth) {
    return `${startMonth}月`;
  }
  if (endMonth) {
    return `${endMonth}月`;
  }
  return "—";
}


function ValueTrackCreateForm({ data, defaultProjectId, onClose }: { data: Props["data"]; defaultProjectId?: string; onClose: () => void }) {
  const router = useRouter();
  const launchedProjectMap = useMemo(
    () => new Map(data.launchedProjectOptions.map((project) => [project.id, project])),
    [data.launchedProjectOptions]
  );
  const projectPickerOptions = useMemo(
    () => data.launchedProjectOptions.map((project) => ({ id: project.id, label: project.title })),
    [data.launchedProjectOptions]
  );
  const [selectedProjectId, setSelectedProjectId] = useState(defaultProjectId ?? data.launchedProjectOptions[0]?.id ?? "");
  const selectedProject = selectedProjectId ? launchedProjectMap.get(selectedProjectId) ?? null : null;
  const [errorMessage, setErrorMessage] = useState("");
  const [trackingSequence, setTrackingSequence] = useState<string>("");
  const [judgementValue, setJudgementValue] = useState("");
  const formRef = useRef<HTMLFormElement>(null);

  // 默认跟踪周期：无记录默认第 1 次，已有记录默认剩余的周期
  useEffect(() => {
    const project = selectedProjectId ? launchedProjectMap.get(selectedProjectId) ?? null : null;
    const taken = project?.existingTrackingSequences ?? [];
    const remaining = ([1, 2] as const).find((sequence) => !taken.includes(sequence));
    setTrackingSequence(remaining ? String(remaining) : "");
  }, [selectedProjectId, launchedProjectMap]);

  const handleSubmit = async () => {
    const form = formRef.current;
    if (!form || !form.reportValidity()) return;
    const formData = new FormData(form);
    try {
      setErrorMessage("");
      await runServerAction(() => createValueTrack(formData));
      router.refresh();
      onClose();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "新增价值跟踪失败");
    }
  };

  return (
    <form ref={formRef} className={stickyDialogFormClassName}>
      <StickyFormScroll>
        <FieldRow>
          <FieldCell label="项目名称" required className="flex-1">
            {defaultProjectId ? (
              <>
                <input type="hidden" name="projectId" value={selectedProjectId} />
                <div className="min-h-[24px] w-full px-1 py-2 text-sm text-foreground">{selectedProject?.title ?? "-"}</div>
              </>
            ) : (
              <ProjectPicker
                name="projectId"
                options={projectPickerOptions}
                defaultValue={selectedProjectId}
                onChange={setSelectedProjectId}
              />
            )}
          </FieldCell>
          <FieldCell label="首版上线时间" className="flex-1">
            <div className="min-h-[24px] w-full px-1 py-2 text-sm text-foreground">{formatDateTimeLabel(selectedProject?.launchedAt)}</div>
          </FieldCell>
        </FieldRow>
        <FieldRow>
          <FieldCell label="工作量(首版/迭代/合计)" className="flex-1">
            <div className="min-h-[24px] w-full px-1 py-2 text-sm text-foreground">
              {selectedProject
                ? `${formatWorkload(selectedProject.firstVersionWorkloadPersonDay)} / ${formatWorkload(selectedProject.postLaunchIterationWorkloadPersonDay)} / ${formatWorkload(selectedProject.workloadPersonDay)} 人天`
                : "-"}
            </div>
          </FieldCell>
          <FieldCell label="首版完成度" className="flex-1">
            <div className="flex min-h-[24px] w-full items-center px-1 py-2 text-sm text-foreground">
              {formatCompletionPercent(selectedProject?.firstVersionCompletionPercent)}
            </div>
          </FieldCell>
        </FieldRow>
        <FieldCell label="预期收益">
          <ClampedReadOnlyText text={selectedProject?.expectedOutcome ?? "-"} />
        </FieldCell>
        <FieldRow>
          <FieldCell label="跟踪周期" required className="flex-1">
            <input type="hidden" name="trackingSequence" value={trackingSequence} />
            <RjSelect
              options={selectedProject?.launchedAt
                ? ([1, 2] as const).map((sequence) => {
                    const dates = getValueTrackingTaskDates(new Date(selectedProject.launchedAt!), sequence);
                    const taken = selectedProject.existingTrackingSequences.includes(sequence);
                    return {
                      value: String(sequence),
                      label: `第 ${sequence} 次跟踪（${formatDateOnlyLabel(dates.periodStartAt)} ~ ${formatDateOnlyLabel(dates.checkpointAt)}）${taken ? "（已有记录）" : ""}`,
                      disabled: taken,
                    };
                  })
                : []}
              value={trackingSequence || null}
              onChange={(v) => setTrackingSequence(String(v ?? ""))}
              placeholder="请选择跟踪周期"
              className="w-full"
            />
          </FieldCell>
          <FieldCell label="价值判断" required className="flex-1">
            <input type="hidden" name="valueJudgement" value={judgementValue} />
            <RjSelect
              options={VALUE_JUDGEMENTS.map((option) => ({ value: option, label: option }))}
              value={judgementValue || null}
              onChange={(v) => setJudgementValue(String(v ?? ""))}
              placeholder="请选择价值判断"
              className="w-full"
            />
          </FieldCell>
        </FieldRow>
        <FieldCell label="实际收益" required>
          <div className="space-y-2">
            <RjTextarea
              name="actualValue"
              rows={2}
              required
              defaultValue={selectedProject?.actualValue ?? ""}
              placeholder="请输入实际收益"
              className="w-full"
            />
            <div className="text-xs text-muted-foreground">本次修改会覆盖上次保存的内容</div>
          </div>
        </FieldCell>
        <FieldCell label="其他成本">
          <RjTextarea
            name="otherCost"
            rows={2}
            defaultValue={selectedProject?.otherCost ?? ""}
            placeholder="请输入其他成本"
            className="w-full"
          />
        </FieldCell>
        <FieldCell label="跟踪结果描述">
          <RjTextarea
            name="trackingResult"
            rows={3}
            placeholder="请输入跟踪结果描述"
            className="w-full"
          />
        </FieldCell>
        <FieldCell label="后续优化">
          <RjTextarea
            name="followUpOptimization"
            rows={3}
            placeholder="请输入后续优化"
            className="w-full"
          />
        </FieldCell>
      </StickyFormScroll>
      <StickyFormFooter>
        {errorMessage ? (
          <div className="rounded-lg border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            {errorMessage}
          </div>
        ) : null}
        <div className="flex justify-end gap-3">
          <Button type="button" variant="outlined" className="rounded-lg" onClick={onClose}>取消</Button>
          <Button type="button" className="rounded-lg" onClick={() => void handleSubmit()}>
            <Plus className="h-4 w-4" />
            创建
          </Button>
        </div>
      </StickyFormFooter>
    </form>
  );
}

const VALUE_TRACK_TASK_STATE_LABELS: Record<string, string> = {
  COMPLETED: "已完成",
  NOT_DUE: "未到期",
  PENDING: "待处理",
  AUTO_COMPLETED: "已完成（自动）",
};

const VALUE_TRACK_TASK_STATE_CLASS: Record<string, string> = {
  COMPLETED: "bg-[#E8FFEA] text-[#00B42A]",
  NOT_DUE: "bg-[#F5F5F5] text-[#777777]",
  PENDING: "bg-[#E8F2FF] text-[#3069F9]",
  AUTO_COMPLETED: "bg-[#E8FFEA] text-[#00B42A]",
};

function formatWorkload(value: number | null | undefined) {
  // 人天展示最多 1 位小数，避免 Float 长尾
  if (value === null || value === undefined) return "-";
  return String(Math.round(value * 10) / 10);
}

function formatCompletionPercent(value: number | null | undefined) {
  // 工作量数据为空（无开发需求/已完成需求缺工作量/总量为 0）时，完成度直接显示「-」
  if (value === null || value === undefined) return "-";
  return `${value.toFixed(1)}%`;
}

/**
 * 价值跟踪任务填报表单（任务制）。
 * 跟踪任务在项目上线时预生成（第 1、第 2 两次检查），本表单只填报既有任务：
 * 指标快照由服务端计算，前端只读；第 2 次检查支持「完成跟踪」最终确认并冻结指标。
 */
function ValueTrackSubmitForm({
  track,
  project,
  onClose,
}: {
  track: Props["data"]["valueTrackItems"][number];
  project: ProjectWorkspaceItem | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [judgementValue, setJudgementValue] = useState(
    isValueJudgement(track.valueJudgement) ? track.valueJudgement : "",
  );
  const sequence = track.trackingSequence;
  const frozen = track.isFinal;
  const notDue = track.taskState === "NOT_DUE";
  const canSave = !frozen;
  const summary = project?.valueTrackSummary ?? null;

  const firstWorkload = summary?.firstVersionWorkloadPersonDay ?? track.firstVersionWorkloadPersonDay;
  const iterationWorkload = summary?.postLaunchIterationWorkloadPersonDay ?? track.postLaunchIterationWorkloadPersonDay;
  const totalWorkload = summary?.totalWorkloadPersonDay ?? track.totalWorkloadPersonDay;
  const completionPercent = summary?.firstVersionCompletionPercent ?? track.firstVersionCompletionPercent;

  const handleSubmit = async () => {
    const form = formRef.current;
    if (!form || !form.reportValidity()) return;
    const formData = new FormData(form);
    try {
      setErrorMessage("");
      await runServerAction(() => submitValueTrack(formData));
      router.refresh();
      onClose();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "保存价值跟踪失败");
    }
  };

  return (
    <form ref={formRef} className={stickyDialogFormClassName}>
      <input type="hidden" name="trackId" value={track.id} />
      <StickyFormScroll>
        <FieldRow>
          <FieldCell label="项目名称" className="flex-1">
            <div className="min-h-[24px] w-full px-1 py-2 text-sm text-foreground">{track.projectTitle}</div>
          </FieldCell>
          <FieldCell label="首版上线时间" className="flex-1">
            <div className="min-h-[24px] w-full px-1 py-2 text-sm text-foreground">{formatDateTimeLabel(project?.launchedAt)}</div>
          </FieldCell>
        </FieldRow>
        <FieldRow>
          <FieldCell label="工作量(首版/迭代/合计)" className="flex-1">
            <div className="min-h-[24px] w-full px-1 py-2 text-sm text-foreground">
              {formatWorkload(firstWorkload)} / {formatWorkload(iterationWorkload)} / {formatWorkload(totalWorkload)} 人天
            </div>
          </FieldCell>
          <FieldCell label="首版完成度" className="flex-1">
            <div className="flex min-h-[24px] w-full items-center px-1 py-2 text-sm text-foreground">
              {formatCompletionPercent(completionPercent)}
            </div>
          </FieldCell>
        </FieldRow>
        <FieldCell label="预期收益">
          <ClampedReadOnlyText text={project?.expectedOutcome ?? "-"} />
        </FieldCell>
        <FieldRow>
          <FieldCell label="跟踪周期" className="flex-1">
            <div className="min-h-[24px] w-full px-1 py-2 text-sm text-foreground">
              <div>
                {sequence ? `第 ${sequence} 次跟踪 · ` : "手动快照 · "}
                {formatDateTimeLabel(track.periodStartAt)} ~ {formatDateTimeLabel(track.checkpointAt)}
              </div>
              <div className="text-xs text-muted-foreground">截止 {formatDateTimeLabel(track.deadlineAt)}</div>
            </div>
          </FieldCell>
          <FieldCell label="价值判断" required className="flex-1">
            <input type="hidden" name="valueJudgement" value={judgementValue} />
            <RjSelect
              options={VALUE_JUDGEMENTS.map((option) => ({ value: option, label: option }))}
              value={judgementValue || null}
              onChange={(v) => setJudgementValue(String(v ?? ""))}
              placeholder="请选择价值判断"
              className="w-full"
            />
          </FieldCell>
        </FieldRow>
        <FieldCell label="实际收益" required>
          <RjTextarea
            name="actualValue"
            rows={2}
            required
            defaultValue={track.actualValue ?? ""}
            placeholder="请输入实际收益"
            className="w-full"
          />
        </FieldCell>
        <FieldCell label="其他成本">
          <RjTextarea
            name="otherCost"
            rows={2}
            defaultValue={track.otherCost ?? project?.otherCost ?? ""}
            placeholder="请输入其他成本"
            className="w-full"
          />
        </FieldCell>
        <FieldCell label="跟踪结果描述">
          <RjTextarea
            name="trackingResult"
            rows={3}
            defaultValue={track.trackingResult ?? ""}
            placeholder="请输入跟踪结果描述"
            className="w-full"
          />
        </FieldCell>
        <FieldCell label="后续优化">
          <RjTextarea
            name="followUpOptimization"
            rows={3}
            defaultValue={track.followUpOptimization ?? ""}
            placeholder="请输入后续优化"
            className="w-full"
          />
        </FieldCell>
        {frozen ? (
          <div className="rounded-lg border border-[#E8F2FF] bg-[#F5F9FF] px-4 py-3 text-sm text-[#3069F9]">
            该任务已完成最终确认，指标已冻结，仅可查看。
          </div>
        ) : null}
        {notDue ? (
          <div className="rounded-lg border border-[#E8F2FF] bg-[#F5F9FF] px-4 py-3 text-sm text-[#3069F9]">
            提醒：该跟踪周期的截止填报检查点为 {formatDateTimeLabel(track.checkpointAt)}，当前尚未到期，可提前填报。
          </div>
        ) : null}
        {track.taskState === "AUTO_COMPLETED" ? (
          <div className="rounded-lg border border-[#E8F2FF] bg-[#F5F9FF] px-4 py-3 text-sm text-[#3069F9]">
            该跟踪任务已于 {formatDateTimeLabel(track.deadlineAt)} 截止且未填报，已自动完成；编辑保存后将转为手动完成。
          </div>
        ) : null}
      </StickyFormScroll>
      <StickyFormFooter>
        {errorMessage ? (
          <div className="rounded-lg border border-destructive/20 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            {errorMessage}
          </div>
        ) : null}
        <div className="flex justify-end gap-3">
          <Button type="button" variant="outlined" className="rounded-lg" onClick={onClose}>取消</Button>
          {canSave ? (
            <Button type="button" className="rounded-lg" onClick={() => void handleSubmit()}>
              <Check className="h-4 w-4" />
              保存
            </Button>
          ) : null}
        </div>
      </StickyFormFooter>
    </form>
  );
}

/** 只读长文本：超过两行缩略展示，提供收起/展开按钮 */
function ClampedReadOnlyText({ text, lines = 2 }: { text: string; lines?: number }) {
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (expanded) return;
    const element = contentRef.current;
    if (!element) return;
    const check = () => setOverflowing(element.scrollHeight > element.clientHeight + 1);
    check();
    const timer = window.setTimeout(check, 100);
    window.addEventListener("resize", check);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", check);
    };
  }, [text, expanded]);

  return (
    <div className="min-w-0 px-1 py-2">
      <div
        ref={contentRef}
        className={`whitespace-pre-wrap break-words text-sm text-foreground ${expanded ? "" : "line-clamp-2"}`}
      >
        {text}
      </div>
      {overflowing ? (
        <button
          type="button"
          className="mt-0.5 text-xs text-[#3069F9] hover:underline"
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "收起" : "展开"}
        </button>
      ) : null}
    </div>
  );
}

function ValueOverviewEditForm({
  item,
  onClose,
}: {
  item: NonNullable<ValueOverviewDialogState>;
  onClose: () => void;
}) {
  const [errorMessage, setErrorMessage] = useState("");
  const [status, setStatus] = useState(item.valueTrackStatus || VALUE_TRACK_STATUS_OBSERVING);
  const [judgementValue, setJudgementValue] = useState(
    isValueJudgement(item.valueJudgement) ? item.valueJudgement : "",
  );
  const showJudgement = status !== VALUE_TRACK_STATUS_PENDING_OBSERVATION;

  return (
    <form
      className={stickyDialogFormClassName}
      onSubmit={async (event) => {
      event.preventDefault();
      const formData = new FormData(event.currentTarget);
      try {
        setErrorMessage("");
        await runServerAction(() => updateProjectValue(formData));
        onClose();
      } catch (error) {
        setErrorMessage(error instanceof Error ? error.message : "保存项目价值失败");
      }
    }}>
      <input type="hidden" name="projectId" value={item.id} />
      <StickyFormScroll>
        <FieldRow>
          <FieldCell label="项目名称" className="flex-1">
            <div className="min-h-[24px] w-full px-1 py-2 text-sm text-foreground">{item.title}</div>
          </FieldCell>
          <FieldCell label="负责人" className="flex-1">
            <div className="min-h-[24px] w-full px-1 py-2 text-sm text-foreground">{item.owner}</div>
          </FieldCell>
        </FieldRow>
        <FieldRow>
          <FieldCell label="首版上线时间" className="flex-1">
            <div className="min-h-[24px] w-full px-1 py-2 text-sm text-foreground">{formatDateTimeLabel(item.launchedAt)}</div>
          </FieldCell>
          <FieldCell label="首版完成度" className="flex-1">
            <div className="flex min-h-[24px] w-full items-center px-1 py-2 text-sm text-foreground">
              {formatCompletionPercent(item.firstVersionCompletionPercent)}
            </div>
          </FieldCell>
        </FieldRow>
        <FieldRow>
          <FieldCell label="工作量(首版/迭代/合计)" className="flex-1">
            <div className="min-h-[24px] w-full px-1 py-2 text-sm text-foreground">
              {formatWorkload(item.firstVersionWorkloadPersonDay)} / {formatWorkload(item.postLaunchIterationWorkloadPersonDay)} / {formatWorkload(item.workloadPersonDay)} 人天
            </div>
          </FieldCell>
          <FieldCell label="预期收益" className="flex-1">
            <ClampedReadOnlyText text={item.expectedOutcome || "—"} />
          </FieldCell>
        </FieldRow>
        <FieldRow>
          <FieldCell label="跟踪状态" required className="flex-1">
            <input type="hidden" name="valueTrackStatus" value={status} />
            <RjSelect
              options={VALUE_TRACK_STATUSES.map((option) => ({ value: option, label: option }))}
              value={status}
              onChange={(v) => setStatus(String(v ?? status))}
              className="w-full"
            />
          </FieldCell>
          <FieldCell label="价值判断" className="flex-1">
            <input type="hidden" name="valueJudgement" value={judgementValue} />
            <RjSelect
              options={VALUE_JUDGEMENTS.map((option) => ({ value: option, label: option }))}
              value={judgementValue || null}
              onChange={(v) => setJudgementValue(String(v ?? ""))}
              placeholder={showJudgement ? "请选择价值判断" : "选择跟踪状态后可填写"}
              disabled={!showJudgement}
              className="w-full"
            />
          </FieldCell>
        </FieldRow>
        <FieldCell label="实际收益">
          <RjTextarea
            name="actualValue"
            rows={2}
            defaultValue={item.actualValue ?? ""}
            placeholder="请输入实际收益"
            className="w-full"
          />
        </FieldCell>
        <FieldCell label="其他成本">
          <RjTextarea
            name="otherCost"
            rows={2}
            defaultValue={item.otherCost ?? ""}
            placeholder="请输入其他成本"
            className="w-full"
          />
        </FieldCell>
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


function ValueTrackDeleteForm({ item, onClose }: { item: Props["data"]["valueTrackItems"][number]; onClose: () => void }) {
  const router = useRouter();
  return (
    <form action={async (formData: FormData) => {
      await runServerAction(() => deleteValueTrack(formData));
      router.refresh();
      onClose();
    }}>
      <input type="hidden" name="trackId" value={item.id} />
      <div className="space-y-4">
        <p className="text-sm text-foreground">确定删除这条价值跟踪记录吗？</p>
        <div className="rounded-lg bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
          项目：{item.projectTitle}
          <br />
          跟踪时间：{formatTrackedAtLabel(item.trackedAt)}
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

function ProjectDeleteForm({ item, onClose }: { item: NonNullable<ProjectDeleteState>; onClose: () => void }) {
  return (
    <form action={async (formData: FormData) => {
      await runServerAction(() => deleteProject(formData));
      onClose();
    }}>
      <input type="hidden" name="projectId" value={item.id} />
      <div className="space-y-4">
        <p className="text-sm text-foreground">确定删除这个项目吗？</p>
        <div className="rounded-lg bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
          项目：{item.title}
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

function QuarterlyWorkDeleteForm({ item, onClose }: { item: Props["data"]["columns"][number]["items"][number]; onClose: () => void }) {
  return (
    <form action={async (formData: FormData) => {
      await runServerAction(() => deleteQuarterlyWork(formData));
      onClose();
    }}>
      <input type="hidden" name="workId" value={item.id} />
      <div className="space-y-4">
        <p className="text-sm text-foreground">确定删除这个需求吗？</p>
        <div className="rounded-lg bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
          需求：{item.title}
          <br />
          所属项目：{item.projectTitle}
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

function CountdownTag({ label, overdue }: { label: string | null; overdue: boolean }) {
  if (!label) {
    return null;
  }

  return (
    <span className={`inline-flex h-6 items-center rounded-full px-2 text-xs font-light leading-[18px] ${overdue ? "bg-[#FFF7E8] text-[#FF7D00]" : "bg-[#E8FFEA] text-[#00B42A]"}`}>
      {label}
    </span>
  );
}

/** 需求状态多选匹配：命中任一已选状态即保留；未选任何状态（空数组）视为全部 */
function taskMatchesStatusFilters(task: ProjectWorkspaceTaskItem, filters: readonly TaskStatusKey[]): boolean {
  if (filters.length === 0) return true;
  return filters.some((filter) => {
    // 延期：未完成且已超过计划结束时间（含未启动、进行中）
    if (filter === "DELAYED") return task.isOverdue;
    if (filter === "COMPLETED") return task.status === "COMPLETED";
    if (filter === "CLOSED") return task.status === "CLOSED";
    if (filter === "IN_PROGRESS") return task.status === "IN_PROGRESS" && !task.isOverdue;
    if (filter === "NOT_STARTED") return task.status === "NOT_STARTED" && !task.isOverdue;
    return false;
  });
}

function getRemainingWeeks(task: ProjectWorkspaceTaskItem) {
  const planEndDate = task.endDate
    ? new Date(task.endDate)
    : task.endMonth
      ? new Date(task.year, task.endMonth, 0)
      : null;
  if (!planEndDate || Number.isNaN(planEndDate.getTime())) return null;
  const diffDays = (planEndDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24);
  return Math.round((diffDays / 7) * 10) / 10;
}

type TaskCardTone = "gray" | "green" | "blue" | "orange" | "red";

function getTaskCardTone(task: ProjectWorkspaceTaskItem): TaskCardTone {
  if (task.status === "COMPLETED") return "green";

  const weeks = getRemainingWeeks(task);
  const overdue = task.isOverdue || (weeks != null && weeks < 0);
  if (task.status === "DELAYED_COMPLETED" || overdue) return "red";

  if (task.status === "IN_PROGRESS") {
    if (weeks != null && weeks >= 0 && weeks <= 2) return "orange";
    return "blue";
  }

  return "gray";
}

function getTaskCardSortRank(task: ProjectWorkspaceTaskItem) {
  const tone = getTaskCardTone(task);
  if (tone === "red") return 0;
  if (tone === "orange") return 1;
  if (tone === "blue") return 2;
  if (tone === "green") return 4;
  if (task.status === "CLOSED") return 5;
  return 3;
}

function sortTaskCards(tasks: ProjectWorkspaceTaskItem[]) {
  return [...tasks].sort((a, b) => getTaskCardSortRank(a) - getTaskCardSortRank(b));
}

function projectTaskCardSurface(tone: TaskCardTone, unstartedClass: string) {
  if (tone === "green") {
    return "bg-[linear-gradient(180deg,#EAFAEB_0%,#F5FFF7_30%,#ffffff_100%)]";
  }
  if (tone === "blue") {
    return "bg-[linear-gradient(180deg,#E9F9FB_0%,#F5FEFF_30%,#ffffff_100%)]";
  }
  if (tone === "orange") {
    return "bg-[linear-gradient(180deg,#FFEEE4_0%,#FFF9F5_30%,#ffffff_100%)]";
  }
  if (tone === "red") {
    return "bg-[linear-gradient(180deg,#FFE4E4_0%,#FFF7F5_30%,#ffffff_100%)]";
  }
  return unstartedClass;
}


/** 把正文里的 http(s) 链接渲染成可新窗口打开的链接，其余文字保持原样 */
const URL_IN_TEXT = /https?:\/\/[^\s<>"']+/g;

function LinkifiedText({ text }: { text: string }) {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(URL_IN_TEXT)) {
    const start = match.index ?? 0;
    const raw = match[0];
    const trailing = raw.match(/[.,;:!?，。；：！？)）」】》]+$/u)?.[0] ?? "";
    const url = trailing ? raw.slice(0, -trailing.length) : raw;
    if (url.length <= "https://".length) continue;
    if (start > lastIndex) nodes.push(text.slice(lastIndex, start));
    nodes.push(
      <a
        key={start}
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => event.stopPropagation()}
        className="text-[#3069F9] underline [overflow-wrap:anywhere]"
      >
        {url}
      </a>,
    );
    if (trailing) nodes.push(trailing);
    lastIndex = start + raw.length;
  }
  if (lastIndex === 0) return <>{text}</>;
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return <>{nodes}</>;
}

function taskSubtitle(task: Pick<ProjectWorkspaceTaskItem, "taskDescription" | "description" | "expectedOutcome">) {
  const taskDescription = task.taskDescription?.trim();
  if (taskDescription) return `描述：${taskDescription}`;
  const goal = task.description?.trim() || task.expectedOutcome?.trim();
  return goal ? `目标：${goal}` : null;
}

/** 文字被截断后才为 true。overflowing 放进依赖，是因为浮层开关会换掉这个节点 */
function useTextOverflow(text: string) {
  const ref = useRef<HTMLSpanElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const check = () => setOverflowing(element.scrollHeight > element.clientHeight + 1);
    const observer = new ResizeObserver(check);
    observer.observe(element);
    check();
    return () => observer.disconnect();
  }, [text, overflowing]);
  return { ref, overflowing };
}

/** 被截断的说明文字：悬停用组件库 Popover 展示全文，链接可点 */
function HoverCopy({ text, className, children }: { text: string; className?: string; children: ReactNode }) {
  const { ref, overflowing } = useTextOverflow(text);
  const [open, setOpen] = useState(false);
  const canOpen = Boolean(text.trim()) && overflowing;
  return (
    <Popover
      trigger="hover"
      position="top"
      open={canOpen && open}
      onOpenChange={(next) => setOpen(canOpen && next)}
      content={(
        <div className="max-h-60 overflow-y-auto whitespace-pre-wrap text-sm leading-[22px] [overflow-wrap:anywhere]">
          <LinkifiedText text={text} />
        </div>
      )}
    >
      <span ref={ref} className={className}>{children}</span>
    </Popover>
  );
}

function ProjectTaskCard({
  task,
  canEdit,
  onEdit,
  onDelete,
  onViewDetail,
  unstartedClass = "bg-[#FAFAFA]",
}: {
  task: ProjectWorkspaceTaskItem;
  canEdit: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onViewDetail: () => void;
  unstartedClass?: string;
}) {
  const completed = task.status === "COMPLETED";
  const tone = getTaskCardTone(task);
  const description = taskSubtitle(task);
  const periodClass = tone === "red" ? "text-[#F53F3F]" : tone === "orange" ? "text-[#FF7D00]" : "text-[#181818]";
  const remain = task.remainingWeeksLabel;
  const remainOverdue = Boolean(remain?.startsWith("逾期"));

  return (
    <div className={`flex h-fit w-full flex-col gap-2 rounded-xl p-4 ${projectTaskCardSurface(tone, unstartedClass)}`}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 text-sm font-medium leading-[22px] text-[#181818]">
          {task.title}
        </div>
        {/* 查看详情：所有用户可见，放在编辑左侧 */}
        <button
          type="button"
          onClick={onViewDetail}
          title="查看详情"
          aria-label={`查看${task.title}的详情`}
          className="group flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[3.5px] bg-white/65 hover:bg-[#E8F2FF]"
        >
          <Eye className="h-3.5 w-3.5 text-[#4B4B4B] group-hover:text-[#3069F9]" />
        </button>
        {canEdit ? (
          <div className="flex h-[22px] shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onEdit}
              className="group flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[3.5px] bg-white/65 hover:bg-[#E8F2FF]"
              aria-label={`编辑${task.title}`}
            >
              <img src="/icons/edit-outlined.png" alt="" width={14} height={14} className="h-3.5 w-3.5 group-hover:hidden" />
              <img src="/icons/edit-outlined-blue.png" alt="" width={14} height={14} className="hidden h-3.5 w-3.5 group-hover:block" />
            </button>
            <button
              type="button"
              onClick={onDelete}
              className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[3.5px] bg-white/65 hover:bg-[#FFECE8]"
              aria-label={`删除${task.title}`}
            >
              <img src="/icons/delete-outlined.png" alt="" width={14} height={14} className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}
      </div>
      {description ? (
        <HoverCopy text={description} className="line-clamp-3 whitespace-pre-wrap text-sm leading-[22px] text-[#777777] [overflow-wrap:anywhere]">
          <LinkifiedText text={description} />
        </HoverCopy>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <div className="flex items-center gap-1 whitespace-nowrap">
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#0655FE] text-[8px] font-semibold leading-[10px] text-white">
            {task.owner.slice(0, 1)}
          </span>
          <span className="text-sm font-light leading-[22px] text-[#181818]">{task.owner}</span>
        </div>
        {/* 周期始终跟随负责人保持在同一行，文字不断行 */}
        <div className="flex items-center gap-2 whitespace-nowrap">
          <img
            src={tone === "red" ? "/icons/task-period-danger.png" : tone === "orange" ? "/icons/task-period-warning.png" : "/icons/project-period.png"}
            alt=""
            width={16}
            height={16}
            className="h-4 w-4"
          />
          <span className={`whitespace-nowrap text-sm font-light leading-[22px] ${periodClass}`}>{task.periodLabel}</span>
        </div>
        {/* 空间不足时逾期/状态标签作为整体换到下一行，不拆字 */}
        <div className="flex items-center gap-2 whitespace-nowrap">
          {remain ? (
            <span className={`inline-flex h-6 items-center whitespace-nowrap rounded-full px-2 text-xs font-light leading-[18px] ${remainOverdue ? "bg-[#FFECE8] text-[#F53F3F]" : "bg-[#FFF7E8] text-[#FF7D00]"}`}>
              {remain}
            </span>
          ) : null}
          <ListStatusTag label={columnTitleByStatus[task.status]} className={taskListStatusTagClass(task)} />
        </div>
        {completed && task.workloadPersonDay != null ? (
          <div className="flex items-center gap-1">
            <img src="/icons/task-workload.svg" alt="" width={16} height={16} className="h-4 w-4" />
            <span className="text-sm font-light leading-[22px] text-[#181818]">{task.workloadPersonDay}人天</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function splitIntoColumns<T>(items: T[], columnCount: number) {
  const columns: T[][] = Array.from({ length: columnCount }, () => []);
  items.forEach((item, index) => {
    columns[index % columnCount].push(item);
  });
  return columns;
}


function TaskMasonryGrid({
  tasks,
  canEdit,
  canManageTask,
  onEditTask,
  onDeleteTask,
  onViewTask,
}: {
  tasks: ProjectWorkspaceTaskItem[];
  canEdit: boolean;
  /** 按需求状态过滤编辑/删除入口（已终态需求关闭） */
  canManageTask?: (task: ProjectWorkspaceTaskItem) => boolean;
  onEditTask: (task: ProjectWorkspaceTaskItem) => void;
  onDeleteTask: (task: ProjectWorkspaceTaskItem) => void;
  onViewTask: (task: ProjectWorkspaceTaskItem) => void;
}) {
  const columnCount = useWorkspaceCardColumnCount();
  const columns = useMemo(() => splitIntoColumns(sortTaskCards(tasks), columnCount), [columnCount, tasks]);

  return (
    <div className="flex items-start gap-4">
      {columns.map((column, columnIndex) => (
        <div key={columnIndex} className="flex min-w-0 flex-1 flex-col gap-4">
          {column.map((task) => (
            <ProjectTaskCard
              key={task.id}
              task={task}
              canEdit={canEdit && (canManageTask ? canManageTask(task) : true)}
              onEdit={() => onEditTask(task)}
              onDelete={() => onDeleteTask(task)}
              onViewDetail={() => onViewTask(task)}
              unstartedClass="bg-white"
            />
          ))}
        </div>
      ))}
    </div>
  );
}

function ProjectValueTrackCard({
  track,
  canEdit,
  onEdit,
  onView,
}: {
  track: ProjectWorkspaceValueTrackItem;
  canEdit: boolean;
  onEdit: () => void;
  onView: () => void;
}) {
  const followUp = formatValueTrackFollowUp(track.followUpOptimization);
  // 跟踪任务由服务端固定预生成（第 1、第 2 两次检查），不提供删除入口
  const editable = canEdit && !track.isFinal;

  return (
    <div className="flex flex-col gap-2 rounded-xl bg-[#FAFAFA] p-4">
      <div className="flex h-[22px] items-center gap-2">
        <div className="min-w-0 flex-1 text-sm font-medium leading-[22px] text-[#181818]">{track.periodLabel}</div>
        {track.taskState !== "COMPLETED" ? (
          <span className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${VALUE_TRACK_TASK_STATE_CLASS[track.taskState] ?? ""}`}>
            {VALUE_TRACK_TASK_STATE_LABELS[track.taskState] ?? track.taskState}
          </span>
        ) : null}
        <div className="flex h-[22px] shrink-0 items-center gap-2">
          {editable ? (
            <button
              type="button"
              onClick={onEdit}
              className="group flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[3.5px] bg-white hover:bg-[#E8F2FF]"
              aria-label={`填报${track.periodLabel}`}
            >
              <img src="/icons/edit-outlined.png" alt="" width={14} height={14} className="h-3.5 w-3.5 group-hover:hidden" />
              <img src="/icons/edit-outlined-blue.png" alt="" width={14} height={14} className="hidden h-3.5 w-3.5 group-hover:block" />
            </button>
          ) : null}
          {/* 查看详情：所有用户可见，放在操作区末尾 */}
          <button
            type="button"
            onClick={onView}
            title="查看详情"
            aria-label={`查看${track.periodLabel}的详情`}
            className="group flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[3.5px] bg-white hover:bg-[#E8F2FF]"
          >
            <Eye className="h-3.5 w-3.5 text-[#4B4B4B] group-hover:text-[#3069F9]" />
          </button>
        </div>
      </div>
      {track.checkpointAt ? (
        <div className="text-xs leading-[18px] text-[#999999]">
          跟踪周期 {formatDateOnlyLabel(track.periodStartAt)} ~ {formatDateOnlyLabel(track.checkpointAt)} · 截止 {formatDateOnlyLabel(track.deadlineAt)}
          {track.completedAt ? ` · 填报于 ${formatTrackedAtLabel(track.completedAt)}` : ""}
        </div>
      ) : null}
      {track.firstVersionCompletionPercent !== null && track.firstVersionCompletionPercent !== undefined ? (
        <div className="text-xs leading-[18px] text-[#999999]">
          首版完成度 {formatCompletionPercent(track.firstVersionCompletionPercent)}

          {track.totalWorkloadPersonDay !== null && track.totalWorkloadPersonDay !== undefined
            ? ` · 首版 ${formatWorkload(track.firstVersionWorkloadPersonDay)} / 迭代 ${formatWorkload(track.postLaunchIterationWorkloadPersonDay)} / 共 ${formatWorkload(track.totalWorkloadPersonDay)} 人天`
            : ""}
        </div>
      ) : null}
      <div className="flex flex-col gap-2">
        {track.trackingResult ? (
          <p className="whitespace-pre-wrap text-sm leading-[22px] text-[#777777]">{track.trackingResult}</p>
        ) : (
          <p className="text-sm leading-[22px] text-[#BBBBBB]">待填写跟踪结果</p>
        )}
        {followUp ? (
          <p className="whitespace-pre-wrap text-sm leading-[22px] text-[#777777]">{followUp}</p>
        ) : null}
      </div>
      <div className="flex items-center gap-1">
        <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#0655FE] text-[8px] font-semibold leading-[10px] text-white">
          {track.owner.slice(0, 1)}
        </span>
        <span className="text-sm font-light leading-[22px] text-[#181818]">{track.owner}</span>
      </div>
    </div>
  );
}

const CREATE_MENU_WIDTH = 164;
function RequirementBreakdownList({
  title,
  items,
}: {
  title: string;
  items: ProjectWorkspaceItem["valueTrackSummary"]["firstVersionRequirements"];
}) {
  if (!items.length) return null;
  return (
    <div className="flex flex-col gap-1">
      <div className="text-xs font-medium leading-[18px] text-[#3D3D3D]">{title}（{items.length}）</div>
      <div className="flex max-h-[180px] flex-col gap-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {items.map((item) => (
          <div key={item.id} className="flex items-center gap-2 rounded-lg bg-[#F5F6F8] px-2 py-1.5 text-xs leading-[18px]">
            <span className="min-w-0 flex-1 truncate text-[#3D3D3D]" title={item.title}>{item.title}</span>
            <span className="shrink-0 text-[#999999]">{item.completedAt ? formatTrackedAtLabel(item.completedAt) : "未完成"}</span>
            {item.trackingPeriodLabel ? <span className="shrink-0 text-[#999999]">{item.trackingPeriodLabel}</span> : null}
            <span className="shrink-0 text-[#999999]">{item.needsDevelopment ? "需开发" : "无需开发"}</span>
            <span className="shrink-0 text-[#3D3D3D]">{item.workloadPersonDay ?? "缺"} 人天</span>
            <span className={`shrink-0 rounded px-1 py-0.5 ${
              item.status === "COMPLETED" ? "bg-[#E8FFEA] text-[#00B42A]"
                : item.status === "IN_PROGRESS" ? "bg-[#E8F2FF] text-[#3069F9]"
                  : item.status === "CLOSED" ? "bg-[#FFECE8] text-[#F53F3F]"
                    : item.status === "DELAYED_COMPLETED" ? "bg-[#FFF7E8] text-[#FF7D00]"
                      : "bg-[#F5F5F5] text-[#777777]"
            }`}>
              {columnTitleByStatus[item.status]}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function ProjectValuePanel({
  project,
  canCreateValueTrack,
  canManageProjectAndValueTracking,
  onCreateValueTrack,
  onEditValueTrack,
  onEditValueOverview,
  onViewTrack,
}: {
  project: ProjectWorkspaceItem;
  canCreateValueTrack: boolean;
  canManageProjectAndValueTracking: boolean;
  onCreateValueTrack: () => void;
  onEditValueTrack: (track: ProjectWorkspaceValueTrackItem) => void;
  onEditValueOverview?: () => void;
  onViewTrack: (track: ProjectWorkspaceValueTrackItem) => void;
}) {
  const judgementTone = valueJudgementTone(project.valueTrackSummary.judgement);
  const summary = project.valueTrackSummary;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex shrink-0 flex-col gap-2">
        <div className="flex h-[22px] items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-sm font-normal leading-[22px] text-[#3D3D3D]">跟踪状态</span>
            <span className={`text-sm font-medium leading-[22px] ${valueTrackStatusClass(summary.status)}`}>
              {summary.status}
            </span>
            {summary.overdue ? (
              <span className="rounded bg-[#FFECE8] px-1.5 py-0.5 text-xs text-[#F53F3F]">逾期待完成</span>
            ) : null}
            {summary.currentSequence ? (
              <span className="text-xs leading-[18px] text-[#999999]">当前：第 {summary.currentSequence} 次检查</span>
            ) : null}
          </div>
          {onEditValueOverview && canManageProjectAndValueTracking ? (
            <button
              type="button"
              onClick={onEditValueOverview}
              className="group flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[3.5px] bg-[#F5F5F5] hover:bg-[#E8F2FF]"
              aria-label="编辑项目价值"
            >
              <img src="/icons/edit-outlined.png" alt="" width={14} height={14} className="h-3.5 w-3.5 group-hover:hidden" />
              <img src="/icons/edit-outlined-blue.png" alt="" width={14} height={14} className="hidden h-3.5 w-3.5 group-hover:block" />
            </button>
          ) : null}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className={`flex h-[85px] flex-col gap-1 rounded-lg px-2 py-2 ${judgementTone.box}`}>
            <div className="text-xs leading-[18px] text-[#3D3D3D]">价值判断</div>
            <div className={`text-sm font-medium leading-[22px] ${judgementTone.text}`}>
              {valueJudgementLabel(summary.judgement)}
            </div>
          </div>
          <div className="flex h-[85px] flex-col gap-1 rounded-lg bg-[#F5F6F8] px-2 py-2">
            <div className="text-xs leading-[18px] text-[#3D3D3D]">实际收益</div>
            <div className="line-clamp-2 text-sm font-medium leading-[22px] text-[#3D3D3D]">
              {emptyMetricText(summary.actualValue)}
            </div>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="flex h-[85px] flex-col gap-1 rounded-lg bg-[#F5F6F8] px-2 py-2">
            <div className="text-xs leading-[18px] text-[#3D3D3D]">
              首版完成度
            </div>
            <div className="text-sm font-medium leading-[22px] text-[#3D3D3D]">
              {formatCompletionPercent(summary.firstVersionCompletionPercent)}
            </div>
          </div>
          <div className="flex h-[85px] flex-col gap-1 rounded-lg bg-[#F5F6F8] px-2 py-2">
            <div className="text-xs leading-[18px] text-[#3D3D3D]">工作量（首版 / 迭代 / 合计）</div>
            <div className="text-sm font-medium leading-[22px] text-[#3D3D3D]">
              {formatWorkload(summary.firstVersionWorkloadPersonDay)} / {formatWorkload(summary.postLaunchIterationWorkloadPersonDay)} / {formatWorkload(summary.totalWorkloadPersonDay)}
            </div>
          </div>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="mb-4 flex h-[22px] shrink-0 items-center gap-2">
          <span className="shrink-0 text-sm leading-[22px] text-[#3D3D3D]">跟踪过程</span>
          <span className="h-px min-w-0 flex-1 bg-[#F0F0F0]" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <div className="flex flex-col gap-4 pb-4">
            {project.valueTracks.length ? (
              project.valueTracks.map((track) => (
                <ProjectValueTrackCard
                  key={track.id}
                  track={track}
                  canEdit={canManageProjectAndValueTracking}
                  onEdit={() => onEditValueTrack(track)}
                  onView={() => onViewTrack(track)}
                />
              ))
            ) : (
              <EmptyProjectSection
                title="暂无跟踪过程"
                description="项目上线后将自动生成第 1、第 2 两次检查任务。"
                buttonLabel="去填报"
                canCreate={canCreateValueTrack && Boolean(project.launchedAt) && project.valueTrackSummary.trackCount < 2}
                onCreate={onCreateValueTrack}
              />
            )}
            {summary.firstVersionRequirements.length + summary.postLaunchRequirements.length > 0 ? (
              <div className="flex flex-col gap-2">
                <div className="flex h-[22px] shrink-0 items-center gap-2">
                  <span className="shrink-0 text-sm leading-[22px] text-[#3D3D3D]">需求构成</span>
                  <span className="h-px min-w-0 flex-1 bg-[#F0F0F0]" />
                </div>
                <RequirementBreakdownList title="首版需求" items={summary.firstVersionRequirements} />
                <RequirementBreakdownList title="上线后迭代需求" items={summary.postLaunchRequirements} />
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function ValueHomeCard({
  project,
  canCreateValueTrack,
  canManageProjectAndValueTracking,
  onCreateValueTrack,
  onEditValueTrack,
  onEditValueOverview,
  onViewDetail,
  onViewTrack,
}: {
  project: ProjectWorkspaceItem;
  canCreateValueTrack: boolean;
  canManageProjectAndValueTracking: boolean;
  onCreateValueTrack: () => void;
  onEditValueTrack: (track: ProjectWorkspaceValueTrackItem) => void;
  onEditValueOverview: () => void;
  onViewDetail: () => void;
  onViewTrack: (track: ProjectWorkspaceValueTrackItem) => void;
}) {
  return (
    <article className="flex h-full w-[320px] shrink-0 flex-col overflow-hidden rounded-xl bg-white">
      <div className="shrink-0 px-4 pt-4">
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1 truncate text-base font-medium leading-6 text-[#181818]">{project.title}</div>
          <div className="flex h-6 shrink-0 items-center gap-2">
            {canCreateValueTrack && project.launchedAt && project.valueTrackSummary.trackCount < 2 ? (
              <button
                type="button"
                aria-label={`为${project.title}新增价值跟踪`}
                onClick={onCreateValueTrack}
                className="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-[4px] p-0 leading-none hover:opacity-80"
              >
                <img src="/icons/add-task.png" alt="" width={24} height={24} className="block h-6 w-6" />
              </button>
            ) : null}
            {/* 查看详情：所有用户可见，放在编辑左侧 */}
            <button
              type="button"
              onClick={onViewDetail}
              title="查看详情"
              aria-label={`查看${project.title}的价值跟踪详情`}
              className="group flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] bg-[#FAFAFA] hover:bg-[#E8F2FF]"
            >
              <Eye className="h-4 w-4 text-[#4B4B4B] group-hover:text-[#3069F9]" />
            </button>
            {canManageProjectAndValueTracking ? (
              <button
                type="button"
                aria-label={`编辑${project.title}的项目价值`}
                onClick={onEditValueOverview}
                className="group flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] bg-[#FAFAFA] hover:bg-[#E8F2FF]"
              >
                <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-4 w-4 group-hover:hidden" />
                <img src="/icons/edit-outlined-blue.png" alt="" width={16} height={16} className="hidden h-4 w-4 group-hover:block" />
              </button>
            ) : null}
          </div>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col px-4 pt-4">
        <ProjectValuePanel
          project={project}
          canCreateValueTrack={canCreateValueTrack}
          canManageProjectAndValueTracking={canManageProjectAndValueTracking}
          onCreateValueTrack={onCreateValueTrack}
          onEditValueTrack={onEditValueTrack}
          onViewTrack={onViewTrack}
        />
      </div>
    </article>
  );
}

function ProjectCreateMenu({
  canCreateTask,
  canCreateValueTrack,
  onCreateTask,
  onCreateValueTrack,
}: {
  canCreateTask: boolean;
  /** 仅已上线项目可手动新增价值跟踪（未上线的开发项目上线后自动生成） */
  canCreateValueTrack: boolean;
  onCreateTask: () => void;
  onCreateValueTrack: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number } | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const updateOpen = (next: boolean) => {
    setOpen(next);
  };

  useLayoutEffect(() => {
    if (!open) {
      setMenuPosition(null);
      return;
    }

    const updatePosition = () => {
      const anchor = wrapperRef.current;
      if (!anchor) return;

      const rect = anchor.getBoundingClientRect();
      const maxLeft = window.innerWidth - CREATE_MENU_VIEWPORT_MARGIN - CREATE_MENU_WIDTH;
      const preferredLeft = rect.left + CREATE_MENU_OFFSET_X;
      const left = Math.max(CREATE_MENU_VIEWPORT_MARGIN, Math.min(preferredLeft, maxLeft));

      setMenuPosition({
        top: rect.bottom + CREATE_MENU_OFFSET_Y,
        left,
      });
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (wrapperRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      updateOpen(false);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") updateOpen(false);
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [open]);

  if (!canCreateTask && !canCreateValueTrack) return null;

  const menu = open && menuPosition ? (
    <div
      ref={menuRef}
      role="menu"
      style={{ top: menuPosition.top, left: menuPosition.left, width: CREATE_MENU_WIDTH }}
      className={`fixed z-50 ${dropdownPanelEnterClass}`}
    >
      <div className={`${dropdownPanelEnterBodyClass} flex flex-col gap-0.5 rounded-lg bg-white p-1.5 shadow-[0_6px_16px_rgba(0,0,0,0.12)]`}>
      {canCreateTask ? (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            updateOpen(false);
            onCreateTask();
          }}
          className="flex h-8 items-center gap-2 rounded-md px-2 text-left text-sm leading-[22px] text-[#181818] hover:bg-[#F5F5F5]"
        >
          <img src="/icons/create-task.svg" alt="" width={16} height={16} className="h-4 w-4" />
          创建需求
        </button>
      ) : null}
      {canCreateValueTrack ? (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            updateOpen(false);
            onCreateValueTrack();
          }}
          className="flex h-8 items-center gap-2 rounded-md px-2 text-left text-sm leading-[22px] text-[#181818] hover:bg-[#F5F5F5]"
        >
          <img src="/icons/create-value-track.svg" alt="" width={16} height={16} className="h-4 w-4" />
          创建价值跟踪过程
        </button>
      ) : null}
      </div>
    </div>
  ) : null;

  return (
    <div ref={wrapperRef} className="flex h-6 w-6 shrink-0 items-center justify-center">
      <button
        type="button"
        aria-label="创建"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => updateOpen(!open)}
        className="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-[4px] p-0 leading-none hover:opacity-80"
      >
        <img src="/icons/add-task.png" alt="" width={24} height={24} className="block h-6 w-6" />
      </button>
      {menu && typeof document !== "undefined" ? createPortal(menu, document.body) : null}
    </div>
  );
}

function ProjectCard({
  project,
  canCreateTask,
  canCreateValueTrack,
  canManageProjectAndValueTracking,
  canManageProductTask,
  canEditTerminalProjectWork,
  onCreateTask,
  onCreateValueTrack,
  onBackfill,
  onViewDetail,
  onEditProject,
  onDeleteProject,
  onEditTask,
  onDeleteTask,
  onEditValueTrack,
  onEditValueOverview,
  onViewTaskDetail,
  onViewTrack,
}: {
  project: ProjectWorkspaceItem;
  canCreateTask: boolean;
  canCreateValueTrack: boolean;
  canManageProjectAndValueTracking: boolean;
  canManageProductTask: boolean;
  canEditTerminalProjectWork: boolean;
  onCreateTask: () => void;
  onCreateValueTrack: () => void;
  onBackfill?: () => void;
  onViewDetail: () => void;
  onEditProject: () => void;
  onDeleteProject: () => void;
  onEditTask: (task: ProjectWorkspaceTaskItem) => void;
  onDeleteTask: (task: ProjectWorkspaceTaskItem) => void;
  onEditValueTrack: (track: ProjectWorkspaceValueTrackItem) => void;
  onEditValueOverview: () => void;
  onViewTaskDetail: (task: ProjectWorkspaceTaskItem) => void;
  onViewTrack: (track: ProjectWorkspaceValueTrackItem) => void;
}) {
  const [panel, setPanel] = useState<"task" | "value">("task");

  return (
    <article className="flex h-full w-[320px] shrink-0 flex-col overflow-hidden rounded-xl border-0 bg-white">
      <div className="shrink-0 bg-white px-4 pt-4">
        <div className="flex flex-col gap-3 pb-4">
          <div className="flex flex-col gap-1">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1 text-base font-medium leading-6 text-[#181818]">{project.title}</div>
              <div className="relative flex h-6 shrink-0 items-center gap-2">
                <ProjectCreateMenu
                  canCreateTask={canCreateTask}
                  canCreateValueTrack={canCreateValueTrack && projectAllowsNewRequirement(project.status) && Boolean(project.launchedAt) && project.valueTrackSummary.trackCount < 2}
                  onCreateTask={onCreateTask}
                  onCreateValueTrack={onCreateValueTrack}
                />
                {onBackfill ? (
                  <button
                    type="button"
                    aria-label="补录需求"
                    title="补录需求"
                    onClick={onBackfill}
                    className="group flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] bg-[#FAFAFA] hover:bg-[#FFF7E8]"
                  >
                    <ScrollText className="h-4 w-4 text-[#FF7D00]" />
                  </button>
                ) : null}
                {/* 查看详情：所有用户可见，放在编辑左侧 */}
                <button
                  type="button"
                  aria-label="查看详情"
                  title="查看详情"
                  onClick={onViewDetail}
                  className="group flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] bg-[#FAFAFA] hover:bg-[#E8F2FF]"
                >
                  <Eye className="h-4 w-4 text-[#4B4B4B] group-hover:text-[#3069F9]" />
                </button>
                {canManageProjectAndValueTracking ? (
                  <>
                    {projectAllowsNewRequirement(project.status) || projectAllowsEditTerminal(project.status, canEditTerminalProjectWork) ? (
                      <button
                        type="button"
                        aria-label="编辑项目"
                        onClick={onEditProject}
                        className="group flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] bg-[#FAFAFA] hover:bg-[#E8F2FF]"
                      >
                        <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-4 w-4 group-hover:hidden" />
                        <img src="/icons/edit-outlined-blue.png" alt="" width={16} height={16} className="hidden h-4 w-4 group-hover:block" />
                      </button>
                    ) : null}
                    {projectAllowsNewRequirement(project.status) || projectAllowsEditTerminal(project.status, canEditTerminalProjectWork) ? (
                      <button
                        type="button"
                        aria-label="删除项目"
                        onClick={onDeleteProject}
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] bg-[#FAFAFA] hover:bg-[#FFECE8]"
                      >
                        <img src="/icons/delete-outlined.png" alt="" width={16} height={16} className="h-4 w-4" />
                      </button>
                    ) : null}
                  </>
                ) : null}
              </div>
            </div>
            <HoverCopy
              text={(project.description || project.expectedOutcome || "").trim()}
              className="line-clamp-2 text-xs leading-[18px] text-[#777777]"
            >
              <LinkifiedText text={project.description || project.expectedOutcome || "暂无项目说明"} />
            </HoverCopy>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <div className="flex items-center gap-1 whitespace-nowrap">
              <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#0655FE] text-[8px] font-medium leading-[10px] text-white">
                {project.owner.slice(0, 1)}
              </span>
              <span className="text-xs font-medium leading-[18px] text-[#777777]">{project.owner}</span>
            </div>
            {/* 周期跟随负责人保持在同一行；逾期/状态标签空间不足时整体换行，均不拆字 */}
            <div className="flex items-center gap-1 whitespace-nowrap text-xs font-medium leading-[18px] text-[#777777]">
              <img src="/icons/project-period.png" alt="" width={16} height={16} className="h-4 w-4" />
              <span className="whitespace-nowrap">{formatCompactQuarterRange(project.startQuarter, project.endQuarter)}</span>
            </div>
            <div className="flex items-center gap-1 whitespace-nowrap">
              {project.remainingWeeksLabel ? (
                <span
                  className={`inline-flex h-5 items-center whitespace-nowrap rounded-full px-2 text-xs leading-[18px] ${project.remainingWeeksLabel.startsWith("逾期") ? "bg-[#FFECE8] text-[#F53F3F]" : "bg-[#FFF7E8] text-[#FF7D00]"}`}
                >
                  {project.remainingWeeksLabel}
                </span>
              ) : null}
              <span
                className={`inline-flex h-5 items-center whitespace-nowrap rounded-[2px] px-2 text-xs leading-[18px] ${projectStatusTagClass[project.status]}`}
              >
                {projectTitleByStatus[project.status]}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {project.productGoals.length ? (
              project.productGoals.slice(0, 2).map((goal) => (
                <span key={goal.id} className="rounded bg-[#F5F5F5] px-2 py-[3px] text-xs leading-[18px] text-[#181818]">
                  {goal.title}
                </span>
              ))
            ) : (
              <span className="rounded bg-[#FFECE8] px-2 py-[3px] text-xs leading-[18px] text-[#F53F3F]">未关联目标</span>
            )}
          </div>
        </div>
        <div className="h-px w-[288px] bg-[#F0F0F0]" />
      </div>

      <div className="flex min-h-0 flex-1 flex-col bg-white px-4 pt-4 pb-0">
        <div className="relative mb-3 grid h-8 shrink-0 grid-cols-2 rounded-[6px] bg-[#F5F5F5] p-1 text-sm">
          <span
            aria-hidden
            className="pointer-events-none absolute top-1 left-1 h-6 w-[calc(50%-4px)] rounded bg-white transition-transform duration-200 ease-[cubic-bezier(0.4,0,0.2,1)]"
            style={{ transform: panel === "value" ? "translateX(100%)" : "translateX(0)" }}
          />
          {[
            { key: "task" as const, label: "需求" },
            { key: "value" as const, label: "价值跟踪" },
          ].map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setPanel(item.key)}
              className={`relative z-10 px-3 text-sm leading-6 transition-colors duration-200 ${
                panel === item.key ? "text-[#3069F9]" : "text-[#181818] hover:text-[#3069F9]"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {panel === "task" ? (
          <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {project.tasks.length ? (
              <div className="flex flex-col gap-4 pb-4">
                {sortTaskCards(project.tasks).map((task) => (
                  <ProjectTaskCard
                    key={task.id}
                    task={task}
                    canEdit={canManageProductTask && workAllowsEdit(task.status, canEditTerminalProjectWork)}
                    onEdit={() => onEditTask(task)}
                    onDelete={() => onDeleteTask(task)}
                    onViewDetail={() => onViewTaskDetail(task)}
                  />
                ))}
              </div>
            ) : (
              <EmptyProjectSection
                title="暂未创建需求"
                description="创建需求，开始你的工作吧！"
                buttonLabel="去创建"
                canCreate={canCreateTask}
                onCreate={onCreateTask}
              />
            )}
          </div>
        ) : (
          <ProjectValuePanel
            project={project}
            canCreateValueTrack={canCreateValueTrack}
            canManageProjectAndValueTracking={canManageProjectAndValueTracking}
            onCreateValueTrack={onCreateValueTrack}
            onEditValueTrack={onEditValueTrack}
            onEditValueOverview={onEditValueOverview}
            onViewTrack={onViewTrack}
          />
        )}
      </div>
    </article>
  );
}

const PROJECT_TREE_COLLAPSE_MS = 300;

function ProjectTreeCollapse({
  open,
  children,
}: {
  open: boolean;
  children: React.ReactNode;
}) {
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(open);
  // 展开动画期间需要 overflow-hidden 裁剪；动画结束后放开，
  // 否则内部 sticky 列（左固定名称列/右固定操作列）会失效
  const [settled, setSettled] = useState(open);

  useEffect(() => {
    if (open) {
      setMounted(true);
      let innerFrame = 0;
      const frame = window.requestAnimationFrame(() => {
        innerFrame = window.requestAnimationFrame(() => setVisible(true));
      });
      const settleTimeout = window.setTimeout(() => setSettled(true), PROJECT_TREE_COLLAPSE_MS);
      return () => {
        window.cancelAnimationFrame(frame);
        window.cancelAnimationFrame(innerFrame);
        window.clearTimeout(settleTimeout);
      };
    }

    setSettled(false);
    setVisible(false);
    const timeout = window.setTimeout(() => setMounted(false), PROJECT_TREE_COLLAPSE_MS);
    return () => window.clearTimeout(timeout);
  }, [open]);

  if (!mounted) return null;

  return (
    <div
      className="grid transition-[grid-template-rows] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]"
      style={{ gridTemplateRows: visible ? "1fr" : "0fr" }}
    >
      <div className={`min-h-0 transition-opacity duration-300 ease-[cubic-bezier(0.4,0,0.2,1)] ${settled ? "" : "overflow-hidden"} ${visible ? "opacity-100" : "opacity-0"}`}>{children}</div>
    </div>
  );
}

// ============ 列表表头排序（项目/需求/价值跟踪三表共用） ============
type SortDir = "asc" | "desc";
type SortState = { field: string; dir: SortDir } | null;

/** 排序状态：点一次升序 → 再点降序 → 第三次清除，恢复列表默认顺序；仅本次会话有效 */
function useListSort() {
  const [sort, setSort] = useState<SortState>(null);
  const toggleSort = useCallback((field: string) => {
    setSort((prev) => {
      if (!prev || prev.field !== field) return { field, dir: "asc" };
      if (prev.dir === "asc") return { field, dir: "desc" };
      return null;
    });
  }, []);
  return { sort, toggleSort };
}

function applySortDir(cmp: number, dir: SortDir) {
  return dir === "asc" ? cmp : -cmp;
}

/** 字符串排序；空值恒排最后 */
function compareSortStrings(a: string | null | undefined, b: string | null | undefined, dir: SortDir) {
  const aText = a?.trim() ?? "";
  const bText = b?.trim() ?? "";
  if (!aText && !bText) return 0;
  if (!aText) return 1;
  if (!bText) return -1;
  return applySortDir(aText.localeCompare(bText, "zh-Hans-CN"), dir);
}

/** 数值排序；空值恒排最后 */
function compareSortNumbers(a: number | null | undefined, b: number | null | undefined, dir: SortDir) {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return applySortDir(a - b, dir);
}

/** 日期排序；空值恒排最后 */
function compareSortDates(a: Date | null | undefined, b: Date | null | undefined, dir: SortDir) {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return applySortDir(a.getTime() - b.getTime(), dir);
}

/** 枚举排序：rank 表内按序号，表外/空值恒排最后 */
function compareSortRanks(a: string | null | undefined, b: string | null | undefined, rank: Record<string, number>, dir: SortDir) {
  const rankOf = (value: string | null | undefined) => {
    if (!value?.trim()) return Number.MAX_SAFE_INTEGER;
    return rank[value] ?? Number.MAX_SAFE_INTEGER - 1;
  };
  return applySortDir(rankOf(a) - rankOf(b), dir);
}

/** 季度编码转月份序号（2026-Q3 → 2026*12+6），用于周期排序 */
function quarterStartMonthIndex(quarter: string | null | undefined) {
  const matched = quarter?.match(/^(\d{4})-Q([1-4])$/);
  if (!matched) return null;
  return Number(matched[1]) * 12 + (Number(matched[2]) - 1) * 3;
}

const projectStatusSortRank: Record<string, number> = {
  NOT_STARTED: 0,
  IN_PROGRESS: 1,
  LAUNCHED: 2,
  COMPLETED: 3,
  CLOSED: 4,
};
const workStatusSortRank: Record<string, number> = {
  NOT_STARTED: 0,
  IN_PROGRESS: 1,
  COMPLETED: 2,
  DELAYED_COMPLETED: 3,
  CLOSED: 4,
};
const trackStatusSortRank: Record<string, number> = {
  [VALUE_TRACK_STATUS_PENDING_OBSERVATION]: 0,
  [VALUE_TRACK_STATUS_OBSERVING]: 1,
  [VALUE_TRACK_STATUS_COMPLETED]: 2,
};
const valueJudgementSortRank: Record<string, number> = {
  "已达预期": 0,
  "超出预期": 1,
  "未达预期": 2,
};
const taskResultSortRank: Record<string, number> = Object.fromEntries(TASK_RESULTS.map((result, index) => [result, index]));

function SortableHeader({
  field,
  label,
  sort,
  onToggle,
  className,
}: {
  field: string;
  label: ReactNode;
  sort: SortState;
  onToggle: (field: string) => void;
  className?: string;
}) {
  const active = sort?.field === field;
  return (
    <button
      type="button"
      onClick={() => onToggle(field)}
      className={`inline-flex items-center gap-1 whitespace-nowrap text-sm leading-[22px] transition-colors ${active ? "font-medium text-[#3069F9]" : "text-[#4B4B4B] hover:text-[#3069F9]"} ${className ?? ""}`}
      aria-label={`按${typeof label === "string" ? label : field}排序`}
    >
      {label}
      {active ? (
        sort.dir === "asc" ? (
          <ChevronUp className="h-3 w-3" />
        ) : (
          <ChevronDown className="h-3 w-3" />
        )
      ) : (
        <ChevronsUpDown className="h-3 w-3 text-[#C9CDD4]" />
      )}
    </button>
  );
}

function formatValueTrackFollowUp(value: string | null | undefined) {
  if (!value?.trim()) return null;
  return value.startsWith("后续优化") ? value : `后续优化：${value}`;
}

function shortQuarterFromPeriodLabel(periodLabel: string) {
  const matched = periodLabel.match(/Q[1-4]/i);
  return matched ? matched[0].toUpperCase() : periodLabel;
}

function ProjectTreeChildRow({
  title,
  description,
  extraDescription,
  descriptionClassName = "mt-0.5 line-clamp-2 text-xs leading-[18px] text-[#777777]",
  meta,
  indent = true,
  statusLabel,
  statusClassName,
  statusExtra,
  owner,
  workload,
  period,
  remainLabel,
  remainClassName,
  completedAt,
  canEdit,
  onEdit,
  onView,
  canDelete,
  onDelete,
}: {
  title: string;
  description?: string | null;
  extraDescription?: string | null;
  descriptionClassName?: string;
  meta?: ReactNode;
  indent?: boolean;
  statusLabel: string;
  statusClassName: string;
  statusExtra?: ReactNode;
  owner: string;
  workload?: number | null;
  period: string;
  remainLabel?: string | null;
  remainClassName?: string;
  completedAt?: Date | string | null;
  canEdit: boolean;
  onEdit: () => void;
  onView?: () => void;
  canDelete?: boolean;
  onDelete?: () => void;
}) {
  return (
    <div
      className={`${projectTreeRowClass} items-center border-b border-[#F2F3F5] bg-white py-3 ${onView ? "cursor-pointer" : ""}`}
      onClick={onView}
    >      <div className={`min-w-0 ${indent ? "col-span-2 pl-[60px]" : ""}`}>
        <div className="text-sm font-medium leading-[22px] text-[#181818]">{title}</div>
        {description ? (
          <HoverCopy text={description} className={descriptionClassName}>
            <LinkifiedText text={description} />
          </HoverCopy>
        ) : null}
        {extraDescription ? (
          <HoverCopy text={extraDescription} className={descriptionClassName}>
            <LinkifiedText text={extraDescription} />
          </HoverCopy>
        ) : null}
      </div>
      {meta ? <div className="min-w-0">{meta}</div> : null}
      <div className="text-sm leading-[22px] text-[#4B4B4B]">{owner}</div>
      <div className="text-right text-sm leading-[22px] text-[#4B4B4B]">{workload ?? "-"}</div>
      <div>
        <ListStatusTag label={statusLabel} className={statusClassName} />
      </div>
      {/* 「是否开发项目」列：项目级字段，需求子行复用此列展示开发方 */}
      <div className="text-sm leading-[22px] text-[#4B4B4B]">{statusExtra ?? "-"}</div>
      <div className="flex flex-wrap items-center gap-2 text-sm leading-[22px] text-[#4B4B4B]">
        <span>{period}</span>
        {remainLabel && remainClassName ? (
          <span className={`inline-flex h-6 items-center rounded-full px-2 text-xs leading-[18px] ${remainClassName}`}>
            {remainLabel}
          </span>
        ) : null}
      </div>
      {/* 需求没有上线时间：占位保持与父级项目行的列对齐（项目列新增「上线时间」） */}
      <div className="text-sm leading-[22px] text-[#4B4B4B]">-</div>
      <div className="text-sm leading-[22px] text-[#4B4B4B]">{formatDateTimeLabel(completedAt)}</div>
      <div className="flex items-center justify-end gap-3" onClick={(event) => event.stopPropagation()}>
        {canEdit ? (
          <button
            type="button"
            onClick={onEdit}
            className="group flex h-[26px] w-[26px] items-center justify-center rounded hover:bg-[#E8F2FF]"
            aria-label={`编辑${title}`}
          >
            <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-4 w-4 group-hover:hidden" />
            <img src="/icons/edit-outlined-blue.png" alt="" width={16} height={16} className="hidden h-4 w-4 group-hover:block" />
          </button>
        ) : null}
        {canDelete && onDelete ? (
          <button
            type="button"
            onClick={onDelete}
            className="flex h-[26px] w-[26px] items-center justify-center rounded hover:bg-[#FFECE8]"
            aria-label={`删除${title}`}
          >
            <img src="/icons/delete-outlined.png" alt="" width={16} height={16} className="h-4 w-4" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

function ProjectExpandedPanel({
  project,
  activePanel,
  canCreateTask,
  canCreateValueTrack,
  canManageProjectAndValueTracking,
  canManageProductTask,
  canEditTerminalProjectWork,
  onSwitchPanel,
  onCreateTask,
  onCreateValueTrack,
  onEditTask,
  onDeleteTask,
  onViewTask,
  onEditValueTrack,
}: {
  project: ProjectWorkspaceItem;
  activePanel: Props["data"]["workspaceFilters"]["projectPanel"];
  canCreateTask: boolean;
  canCreateValueTrack: boolean;
  canManageProjectAndValueTracking: boolean;
  canManageProductTask: boolean;
  canEditTerminalProjectWork: boolean;
  onSwitchPanel: (panel: Props["data"]["workspaceFilters"]["projectPanel"]) => void;
  onCreateTask: () => void;
  onCreateValueTrack: () => void;
  onEditTask: (task: ProjectWorkspaceTaskItem) => void;
  onDeleteTask: (task: ProjectWorkspaceTaskItem) => void;
  onViewTask: (task: ProjectWorkspaceTaskItem) => void;
  onEditValueTrack: (track: ProjectWorkspaceValueTrackItem) => void;
}) {
  const showingTasks = activePanel !== "value";
  const judgementTone = valueJudgementTone(project.valueTrackSummary.judgement);

  return (
    <div className="bg-white">
      <div className="px-4 py-2 pl-[74px]">
        <div className="relative grid h-8 w-[330px] grid-cols-2 rounded-[6px] bg-[#F5F5F5] p-1 text-sm">
          <span
            aria-hidden
            className="pointer-events-none absolute top-1 left-1 h-6 w-[calc(50%-4px)] rounded bg-white transition-transform duration-200 ease-[cubic-bezier(0.4,0,0.2,1)]"
            style={{ transform: showingTasks ? "translateX(0)" : "translateX(100%)" }}
          />
          {[
            { key: "task" as const, label: "需求" },
            { key: "value" as const, label: "价值跟踪" },
          ].map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => onSwitchPanel(item.key)}
              className={`relative z-10 px-3 text-sm leading-6 transition-colors duration-200 ${
                (item.key === "value" ? !showingTasks : showingTasks) ? "text-[#3069F9]" : "text-[#181818] hover:text-[#3069F9]"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {showingTasks ? (
        project.tasks.length ? (
          <div>
            {project.tasks.map((task) => {
              const remain = task.remainingWeeksLabel;
              const remainOverdue = Boolean(remain?.startsWith("逾期"));
              return (
                <ProjectTreeChildRow
                  key={task.id}
                  title={task.title}
                  statusLabel={columnTitleByStatus[task.status]}
                  statusClassName={taskListStatusTagClass(task)}
                  statusExtra={task.developmentSource ? (
                    <span className={`rounded px-1.5 py-0.5 text-xs leading-[18px] ${developmentSourceTagClass(task.developmentSource)}`}>{developmentSourceLabel(task.developmentSource)}</span>
                  ) : null}
                  owner={task.owner}
                  workload={task.workloadPersonDay}
                  period={task.periodLabel}
                  remainLabel={remain}
                  remainClassName={remainOverdue ? "bg-[#FFECE8] text-[#F53F3F]" : "bg-[#FFF7E8] text-[#FF7D00]"}
                  completedAt={task.completedAt}
                  canEdit={canManageProductTask && workAllowsEdit(task.status, canEditTerminalProjectWork)}
                  onEdit={() => onEditTask(task)}
                  onView={() => onViewTask(task)}
                  canDelete={canManageProductTask && workAllowsEdit(task.status, canEditTerminalProjectWork)}
                  onDelete={() => onDeleteTask(task)}
                />
              );
            })}
          </div>
        ) : (
          <div className="py-6">
            <EmptyProjectSection
              title="暂未创建需求"
              description="创建需求，开始你的工作吧！"
              buttonLabel="去创建"
              canCreate={canCreateTask}
              onCreate={onCreateTask}
            />
          </div>
        )
      ) : (
        <div>
          <div className="flex flex-col gap-2 px-[74px] py-2">
            <div className="flex items-center gap-2">
              <span className="text-sm leading-[22px] text-[#3D3D3D]">跟踪状态</span>
              <span className={`text-sm font-medium leading-[22px] ${valueTrackStatusClass(project.valueTrackSummary.status)}`}>
                {project.valueTrackSummary.status}
              </span>
              {project.valueTrackSummary.overdue ? (
                <span className="rounded bg-[#FFECE8] px-1.5 py-0.5 text-xs text-[#F53F3F]">逾期待完成</span>
              ) : null}
            </div>
            <div className="flex items-center gap-4">
              <div className={`flex h-[38px] w-[140px] shrink-0 items-center gap-2 rounded-lg px-2 ${judgementTone.box}`}>
                <span className="shrink-0 text-xs leading-[18px] text-[#3D3D3D]">价值判断</span>
                <span className={`truncate text-sm font-medium leading-[22px] ${judgementTone.text}`}>
                  {valueJudgementLabel(project.valueTrackSummary.judgement)}
                </span>
              </div>
              <div className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 text-xs leading-[18px] text-[#3D3D3D]">首版完成度</span>
                <span className="truncate text-sm font-medium leading-[22px] text-[#3D3D3D]">
                  {formatCompletionPercent(project.valueTrackSummary.firstVersionCompletionPercent)}
                  {project.valueTrackSummary.firstVersionCompletionPercent !== null
                    ? ""
                    : ""}
                </span>
              </div>
              <div className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 text-xs leading-[18px] text-[#3D3D3D]">实际收益</span>
                <span className="truncate text-sm font-medium leading-[22px] text-[#3D3D3D]">
                  {emptyMetricText(project.valueTrackSummary.actualValue)}
                </span>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 py-2 pr-4 pl-[74px]">
            <span className="shrink-0 text-sm leading-[22px] text-[#3D3D3D]">跟踪过程</span>
            <span className="h-px min-w-0 flex-1 bg-[#F0F0F0]" />
          </div>
          {project.valueTracks.length ? (
            <div>
              {project.valueTracks.map((track) => (
                <ProjectTreeChildRow
                  key={track.id}
                  title={track.checkpointAt
                    ? `${track.periodLabel}（${formatDateOnlyLabel(track.periodStartAt)} ~ ${formatDateOnlyLabel(track.checkpointAt)}）`
                    : track.periodLabel}
                  description={track.trackingResult ?? "待填写跟踪结果"}
                  extraDescription={formatValueTrackFollowUp(track.followUpOptimization)}
                  descriptionClassName="mt-1 text-sm leading-[22px] text-[#777777]"
                  statusLabel={VALUE_TRACK_TASK_STATE_LABELS[track.taskState] ?? track.taskState}
                  statusClassName={VALUE_TRACK_TASK_STATE_CLASS[track.taskState] ?? ""}
                  owner={track.owner || project.owner}
                  period={track.checkpointAt ? `跟踪周期 ${formatDateOnlyLabel(track.periodStartAt)} ~ ${formatDateOnlyLabel(track.checkpointAt)}` : shortQuarterFromPeriodLabel(track.periodLabel)}
                  canEdit={canManageProjectAndValueTracking && !track.isFinal}
                  onEdit={() => onEditValueTrack(track)}
                />
              ))}
            </div>
          ) : (
            <div className="py-6">
              <EmptyProjectSection
                title="暂无跟踪过程"
                description="项目上线后将自动生成第 1、第 2 两次检查任务。"
                buttonLabel="去填报"
                canCreate={canCreateValueTrack && Boolean(project.launchedAt) && project.valueTrackSummary.trackCount < 2}
                onCreate={onCreateValueTrack}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ProjectListActionButtons({
  canCreate,
  canManage,
  canEdit,
  onCreate,
  onBackfill,
  onEdit,
  onDelete,
}: {
  canCreate: boolean;
  canManage: boolean;
  /** 编辑入口独立开关：已终态项目关闭编辑，但保留删除 */
  canEdit?: boolean;
  onCreate: () => void;
  onBackfill?: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const editAllowed = canEdit ?? canManage;
  // 一行最多 4 个按钮（4×26+3×8=128px），超过自动换为两行；查看详情由整行点击承担，不再占操作栏
  return (
    <div className="flex max-w-[128px] flex-wrap items-center justify-end gap-2">
      {canCreate ? (
        <button
          type="button"
          onClick={onCreate}
          className="group flex h-[26px] w-[26px] items-center justify-center rounded hover:bg-[#E8F2FF]"
          aria-label="新增"
        >
          <img src="/icons/plus-outlined.png" alt="" width={16} height={16} className="h-4 w-4 group-hover:hidden" />
          <img src="/icons/plus-outlined-blue.png" alt="" width={16} height={16} className="hidden h-4 w-4 group-hover:block" />
        </button>
      ) : null}
      {onBackfill ? (
        <button
          type="button"
          onClick={onBackfill}
          title="补录需求"
          aria-label="补录需求"
          className="group flex h-[26px] w-[26px] items-center justify-center rounded hover:bg-[#FFF7E8]"
        >
          <ScrollText className="h-4 w-4 text-[#FF7D00]" />
        </button>
      ) : null}
      {editAllowed ? (
          <button
            type="button"
            onClick={onEdit}
            className="group flex h-[26px] w-[26px] items-center justify-center rounded hover:bg-[#E8F2FF]"
            aria-label="编辑"
          >
            <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-4 w-4 group-hover:hidden" />
            <img src="/icons/edit-outlined-blue.png" alt="" width={16} height={16} className="hidden h-4 w-4 group-hover:block" />
          </button>
      ) : null}
      {canManage ? (
          <button
            type="button"
            onClick={onDelete}
            className="flex h-[26px] w-[26px] items-center justify-center rounded hover:bg-[#FFECE8]"
            aria-label="删除"
          >
            <img src="/icons/delete-outlined.png" alt="" width={16} height={16} className="h-4 w-4" />
          </button>
      ) : null}
    </div>
  );
}

/** 详情抽屉需求卡片底色：逾期/延期=warning 橙、已完成=绿、进行中=蓝、其他=中性灰（设计稿方案B渐变） */
function detailTaskCardBackground(task: ProjectWorkspaceTaskItem): string {
  if (task.isOverdue || task.status === "DELAYED_COMPLETED") {
    // token: warning gradient
    return "linear-gradient(180deg, #FFEEE4 0%, #FFF9F5 30%, #FAFAFA 100%)";
  }
  if (task.status === "COMPLETED") {
    // token: success gradient
    return "linear-gradient(180deg, #EAFAEB 0%, #F5FFF7 30%, #FAFAFA 100%)";
  }
  if (task.status === "IN_PROGRESS") {
    // token: info gradient
    return "linear-gradient(180deg, #E9F9FB 0%, #F5FEFF 30%, #FAFAFA 100%)";
  }
  // token: bg_index_1/bg-Layout-secondary
  return "#FAFAFA";
}

/**
 * 项目详情抽屉（设计稿：项目详情/需求 方案B）。
 * 右侧 600px 抽屉：固定头部（返回、项目名+状态、目标标签、编辑项目、摘要指标），
 * 滚动区为项目目标/预期收益卡 + 需求/价值跟踪 Tabs。
 */
function ProjectDetailDrawer({
  project,
  canEditProject,
  canCreateTask,
  canEditTerminalProjectWork,
  canManageValueTracking,
  onClose,
  onEditProject,
  onCreateTask,
  onEditTask,
  onEditValueOverview,
  onEditValueTrack,
  onViewTask,
}: {
  project: ProjectWorkspaceItem;
  canEditProject: boolean;
  canCreateTask: boolean;
  canEditTerminalProjectWork: boolean;
  canManageValueTracking: boolean;
  onClose: () => void;
  onEditProject: () => void;
  onCreateTask: () => void;
  onEditTask: (task: ProjectWorkspaceTaskItem) => void;
  onEditValueOverview: () => void;
  onEditValueTrack: (track: ProjectWorkspaceValueTrackItem) => void;
  onViewTask: (task: ProjectWorkspaceTaskItem) => void;
}) {
  const [tab, setTab] = useState<"task" | "value">("task");
  const summary = project.valueTrackSummary;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    // z-30：低于编辑弹窗（Dialog z-40），编辑时抽屉保持打开、弹窗覆盖在上层，取消/保存后回到抽屉
    <div className="fixed inset-0 z-30">
      {/* token: 遮罩 rgba(29,27,36,0.38) */}
      <div className="absolute inset-0 bg-[rgba(29,27,36,0.38)]" onClick={onClose} />
      {/* token: 抽屉 bg_index_1/bg-layout #F5F5F5，阴影 -12px 0 32px rgba(30,24,48,0.12) */}
      <div className="absolute bottom-4 right-4 top-4 flex w-[600px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-2xl bg-[#F5F5F5] shadow-[-12px_0_32px_0_rgba(30,24,48,0.12)]">
        {/* 固定头部：bg-container #FFFFFF，底部分割线 token line_index_1/split #F0F0F0 */}
        <div className="shrink-0 border-b border-[#F0F0F0] bg-white px-4 pt-4">
          <div className="flex items-start gap-4">
            <button
              type="button"
              onClick={onClose}
              aria-label="返回"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[#F4F4F6] text-[#181818] hover:bg-[#E8F2FF]"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-base font-semibold leading-6 text-[#181818]">{project.title}</span>
                <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-[3px] text-xs leading-[18px] ${projectStatusTagClass[project.status]}`}>
                  <span className="h-1 w-1 rounded-full bg-current" />
                  {projectTitleByStatus[project.status]}
                </span>
                <span className={`inline-flex shrink-0 items-center rounded-full px-2 py-[3px] text-xs leading-[18px] ${project.needsDevelopment ? "bg-[#E8F2FF] text-[#3069F9]" : "bg-[#F5F5F5] text-[#777777]"}`}>
                  {project.needsDevelopment ? "开发项目" : "非开发项目"}
                </span>
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                {project.productGoals.length ? (
                  project.productGoals.map((goal) => (
                    <span key={goal.id} className="rounded bg-[#F5F5F5] px-2 py-[3px] text-xs leading-[18px] text-[#181818]">
                      {goal.title}
                    </span>
                  ))
                ) : (
                  <span className="rounded bg-[#FFECE8] px-2 py-[3px] text-xs leading-[18px] text-[#F53F3F]">未关联目标</span>
                )}
              </div>
            </div>
            {canEditProject ? (
              <button
                type="button"
                onClick={onEditProject}
                className="flex h-8 shrink-0 items-center gap-2 rounded-md bg-[#FAFAFA] px-4 text-sm leading-[22px] text-[#181818] hover:bg-[#E8F2FF]"
              >
                <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-4 w-4" />
                编辑项目
              </button>
            ) : null}
          </div>
          {/* 摘要指标：第一行 负责人/项目周期/累计工作量，第二行 创建时间/上线时间/完成时间 */}
          <div className="flex flex-col gap-3 pb-4 pl-10 pt-4">
            <div className="flex items-center">
              <div className="min-w-0 flex-1">
                <div className="text-xs leading-[18px] text-[#777777]">项目负责人</div>
                <div className="mt-1 flex items-center gap-2">
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#3069F9] text-[10px] font-semibold leading-[14px] text-white">
                    {project.owner.slice(0, 1)}
                  </span>
                  <span className="truncate text-sm font-semibold leading-[22px] text-[#181818]">
                    {project.owner}{project.teamName ? ` · ${project.teamName}` : ""}
                  </span>
                </div>
              </div>
              <div className="h-6 w-px shrink-0 bg-[#F0F0F0]" />
              <div className="min-w-0 flex-1 pl-4">
                <div className="text-xs leading-[18px] text-[#777777]">项目周期</div>
                <div className="mt-1 truncate text-sm font-semibold leading-[22px] text-[#181818]">
                  {formatListQuarterRange(project.startQuarter, project.endQuarter)}
                </div>
              </div>
              <div className="h-6 w-px shrink-0 bg-[#F0F0F0]" />
              <div className="min-w-0 flex-1 pl-4">
                <div className="text-xs leading-[18px] text-[#777777]">累计工作量（人天）</div>
                <div className="mt-1 truncate text-sm font-semibold leading-[22px] text-[#181818]">
                  {formatWorkload(project.workloadPersonDay)}
                </div>
              </div>
            </div>
            <div className="flex items-center">
              <div className="min-w-0 flex-1">
                <div className="text-xs leading-[18px] text-[#777777]">创建时间</div>
                <div className="mt-1 truncate text-sm font-semibold leading-[22px] text-[#181818]">{formatDateTimeLabel(project.createdAt)}</div>
              </div>
              <div className="h-6 w-px shrink-0 bg-[#F0F0F0]" />
              <div className="min-w-0 flex-1 pl-4">
                <div className="text-xs leading-[18px] text-[#777777]">上线时间</div>
                <div className="mt-1 truncate text-sm font-semibold leading-[22px] text-[#181818]">{formatDateTimeLabel(project.launchedAt)}</div>
              </div>
              <div className="h-6 w-px shrink-0 bg-[#F0F0F0]" />
              <div className="min-w-0 flex-1 pl-4">
                <div className="text-xs leading-[18px] text-[#777777]">完成时间</div>
                <div className="mt-1 truncate text-sm font-semibold leading-[22px] text-[#181818]">{formatDateTimeLabel(project.completedAt)}</div>
              </div>
            </div>
            {project.status === "CLOSED" ? (
              <div>
                <div className="text-xs leading-[18px] text-[#777777]">关闭原因</div>
                <div className="mt-1 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#181818]">{project.closeReason?.trim() || "-"}</div>
              </div>
            ) : null}
          </div>
        </div>

        {/* 滚动内容 */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="flex flex-col gap-4">
            {/* 项目描述卡：bg-container #FFFFFF，radius 16px */}
            <div className="rounded-2xl bg-white p-4">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#4B4B4B]" />
                <span className="text-sm font-semibold leading-[22px] text-[#181818]">项目描述</span>
              </div>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#181818]">
                {project.description?.trim() || "暂无项目描述"}
              </p>
            </div>
            {/* 预期收益卡 */}
            <div className="rounded-2xl bg-white p-4">
              <div className="flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-[#4B4B4B]" />
                <span className="text-sm font-semibold leading-[22px] text-[#181818]">预期收益</span>
              </div>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#4B4B4B]">
                {project.expectedOutcome?.trim() || "暂无预期收益"}
              </p>
            </div>

            {/* 关联需求卡：需求 / 价值跟踪 Tabs */}
            <div className="rounded-2xl bg-white px-4 pb-4">
              <div className="flex items-center">
                <div className="flex items-center gap-6">
                  {([
                    { key: "task" as const, label: "需求" },
                    { key: "value" as const, label: "价值跟踪" },
                  ]).map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setTab(item.key)}
                      className={`relative flex h-12 items-center text-sm leading-[22px] ${
                        tab === item.key ? "font-medium text-[#181818]" : "text-[#4B4B4B] hover:text-[#181818]"
                      }`}
                    >
                      {item.label}
                      {tab === item.key ? (
                        <span className="absolute bottom-0 left-0 h-0.5 w-full rounded-full bg-[#3069F9]" />
                      ) : null}
                    </button>
                  ))}
                </div>
                <div className="flex-1" />
                {tab === "task" && canCreateTask ? (
                  <button
                    type="button"
                    onClick={onCreateTask}
                    aria-label="新增需求"
                    title="新增需求"
                    className="flex h-6 w-6 items-center justify-center rounded bg-[#181818] text-white hover:opacity-80"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                ) : null}
              </div>

              {tab === "task" ? (
                <div className="flex flex-col gap-4 pt-4">
                  {project.tasks.length ? (
                    project.tasks.map((task) => (
                      <div
                        key={task.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => onViewTask(task)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            onViewTask(task);
                          }
                        }}
                        className="cursor-pointer rounded-xl p-4 transition-shadow hover:shadow-md"
                        style={{ background: detailTaskCardBackground(task) }}
                      >
                        <div className="flex items-center gap-2">
                          <span className="min-w-0 flex-1 truncate text-sm font-medium leading-[22px] text-[#181818]">{task.title}</span>
                          <ListStatusTag label={columnTitleByStatus[task.status]} className={taskListStatusTagClass(task)} />
                          {workAllowsEdit(task.status, canEditTerminalProjectWork) ? (
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                onEditTask(task);
                              }}
                              aria-label={`编辑${task.title}`}
                              className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded border border-[rgba(255,255,255,0.65)] bg-white text-[#4B4B4B] hover:text-[#3069F9]"
                            >
                              <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-3 w-3" />
                            </button>
                          ) : null}
                        </div>
                        <p className="mt-2 line-clamp-3 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#777777]">
                          {(() => {
                            const subtitle = taskSubtitle(task);
                            return subtitle ? <LinkifiedText text={subtitle} /> : "-";
                          })()}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                          <span className="flex items-center gap-1">
                            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#0655FE] text-[8px] font-semibold leading-[10px] text-white">
                              {task.owner.slice(0, 1)}
                            </span>
                            <span className="text-sm leading-[22px] text-[#181818]">{task.owner}</span>
                          </span>
                          <span className="flex items-center gap-1">
                            <CalendarDays className={`h-4 w-4 ${task.isOverdue ? "text-[#FF7D00]" : "text-[#181818]"}`} />
                            <span className={`text-sm leading-[22px] ${task.isOverdue ? "text-[#FF7D00]" : "text-[#181818]"}`}>{task.periodLabel}</span>
                          </span>
                          {task.remainingWeeksLabel ? (
                            <span className={`inline-flex h-6 items-center rounded-full px-2 text-xs leading-[18px] ${task.remainingWeeksLabel.startsWith("逾期") ? "bg-[#FFECE8] text-[#F53F3F]" : "bg-[#FFF7E8] text-[#FF7D00]"}`}>
                              {task.remainingWeeksLabel}
                            </span>
                          ) : null}
                          {task.workloadPersonDay !== null && task.workloadPersonDay !== undefined ? (
                            <span className="flex items-center gap-1">
                              <Clock3 className="h-4 w-4 text-[#181818]" />
                              <span className="text-sm leading-[22px] text-[#181818]">{formatWorkload(task.workloadPersonDay)}人天</span>
                            </span>
                          ) : null}
                        </div>
                      </div>
                    ))
                  ) : (
                    <p className="py-6 text-center text-sm text-[#777777]">暂无需求</p>
                  )}
                </div>
              ) : (
                <div className="flex flex-col gap-4 pt-4">
                  {/* 跟踪摘要：跟踪状态置顶；价值判断按值变色（未达红/已达蓝/超预期绿），与首版完成度分底色；盒子与下方跟踪记录卡同宽 */}
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs leading-[18px] text-[#777777]">跟踪状态</span>
                      <span className="text-sm font-semibold leading-[22px] text-[#181818]">{summary.status}</span>
                      <div className="flex-1" />
                      {canManageValueTracking ? (
                        <button
                          type="button"
                          onClick={onEditValueOverview}
                          title="编辑项目价值"
                          aria-label="编辑项目价值"
                          className="flex h-[26px] w-[26px] items-center justify-center rounded bg-[#F5F6F8] text-[#4B4B4B] hover:bg-[#E8F2FF] hover:text-[#3069F9]"
                        >
                          <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-3.5 w-3.5" />
                        </button>
                      ) : null}
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-3">
                      <div className={`rounded-xl p-3 ${valueJudgementTone(summary.judgement).box}`}>
                        <div className="text-xs leading-[18px] text-[#777777]">价值判断</div>
                        <div className={`mt-1 text-sm font-semibold leading-[22px] ${valueJudgementTone(summary.judgement).text}`}>
                          {valueJudgementLabel(summary.judgement)}
                        </div>
                      </div>
                      <div className="rounded-xl bg-[#F7F8FA] p-3">
                        <div className="text-xs leading-[18px] text-[#777777]">首版完成度</div>
                        <div className="mt-1 text-sm font-semibold leading-[22px] text-[#181818]">
                          {formatCompletionPercent(summary.firstVersionCompletionPercent)}
                          {summary.totalWorkloadPersonDay !== null ? (
                            <span className="ml-1 text-xs font-normal text-[#777777]">
                              （{formatWorkload(summary.firstVersionWorkloadPersonDay)}/{formatWorkload(summary.postLaunchIterationWorkloadPersonDay)}/{formatWorkload(summary.totalWorkloadPersonDay)}）
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                    {/* 实际收益 / 其他成本：与上方两盒同边距的整行盒子 */}
                    <div className="mt-3 rounded-xl bg-[#F7F8FA] p-3">
                      <div className="text-xs leading-[18px] text-[#777777]">实际收益</div>
                      <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#181818]">{summary.actualValue?.trim() || "-"}</p>
                    </div>
                    <div className="mt-3 rounded-xl bg-[#F7F8FA] p-3">
                      <div className="text-xs leading-[18px] text-[#777777]">其他成本</div>
                      <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#181818]">{project.otherCost?.trim() || "-"}</p>
                    </div>
                  </div>
                  {/* 跟踪过程：标题 + 右侧横线（设计稿） */}
                  <div className="flex items-center gap-3">
                    <span className="shrink-0 text-sm font-semibold leading-[22px] text-[#181818]">跟踪过程</span>
                    <div className="h-px flex-1 bg-[#F0F0F0]" />
                  </div>
                  {project.valueTracks.length ? (
                    project.valueTracks.map((track) => (
                      <div key={track.id} className="rounded-xl bg-[#FAFAFA] p-4">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-sm font-medium leading-[22px] text-[#181818]">{track.periodLabel}</span>
                            <ListStatusTag label={VALUE_TRACK_TASK_STATE_LABELS[track.taskState] ?? track.taskState} className={VALUE_TRACK_TASK_STATE_CLASS[track.taskState] ?? "bg-[#F5F5F5] text-[#777777]"} />
                            {track.isFinal ? (
                              <ListStatusTag label="最终确认" className="bg-[#E8FFEA] text-[#00B42A]" />
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="text-xs leading-[18px] text-[#777777]">{formatDateTimeLabel(track.trackedAt)}</span>
                            {canManageValueTracking ? (
                              <button
                                type="button"
                                onClick={() => onEditValueTrack(track)}
                                title="编辑跟踪记录"
                                aria-label={`编辑${track.periodLabel}`}
                                className="flex h-[26px] w-[26px] items-center justify-center rounded bg-white text-[#4B4B4B] hover:bg-[#E8F2FF] hover:text-[#3069F9]"
                              >
                                <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-3.5 w-3.5" />
                              </button>
                            ) : null}
                          </div>
                        </div>
                        {track.periodStartAt && track.checkpointAt ? (
                          <div className="mt-1 text-xs leading-[18px] text-[#777777]">
                            跟踪周期 {formatDateTimeLabel(track.periodStartAt)} ~ {formatDateTimeLabel(track.checkpointAt)}
                          </div>
                        ) : null}
                        <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#777777]">
                          {track.trackingResult?.trim() || "待填写跟踪结果"}
                        </p>
                        {track.followUpOptimization?.trim() ? (
                          <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#777777]">
                            <span className="text-[#4B4B4B]">后续优化：</span>
                            {track.followUpOptimization}
                          </p>
                        ) : null}
                        {track.actualValue?.trim() || valueJudgementLabel(track.valueJudgement) !== "-" ? (
                          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs leading-[18px] text-[#777777]">
                            {track.actualValue?.trim() ? <span>实际收益：{track.actualValue}</span> : null}
                            {valueJudgementLabel(track.valueJudgement) !== "-" ? <span>价值判断：{valueJudgementLabel(track.valueJudgement)}</span> : null}
                          </div>
                        ) : null}
                      </div>
                    ))
                  ) : (
                    <p className="py-6 text-center text-sm text-[#777777]">暂无跟踪记录</p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 需求结果标签样式（详情抽屉「交付与复盘」）：已达标绿、未达标红 */
function taskResultTagClass(taskResult: string | null): string {
  if (taskResult === "已达标") return "bg-[#E9F8ED] text-[#29A35A]";
  if (taskResult === "未达标") return "bg-[#FFECE8] text-[#F53F3F]";
  return "bg-[#F5F5F5] text-[#777777]";
}

/**
 * 需求详情抽屉（设计稿：项目详情 方案B 需求版）。
 * 右侧 600px 抽屉：固定头部（返回、需求名+状态、所属项目、编辑需求、摘要指标），
 * 滚动区为需求周期/需求描述/需求目标卡 + 交付与复盘卡。
 */
function RequirementDetailDrawer({
  task,
  canEdit,
  onClose,
  onEdit,
}: {
  task: ProjectWorkspaceTaskItem;
  canEdit: boolean;
  onClose: () => void;
  onEdit: () => void;
}) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const periodText = task.startDate || task.endDate
    ? `${formatDateTimeLabel(task.startDate)} 至 ${formatDateTimeLabel(task.endDate)}`
    : task.periodLabel || "-";

  return (
    // z-30：低于编辑弹窗（Dialog z-40），编辑时抽屉保持打开、弹窗覆盖在上层，取消/保存后回到抽屉
    <div className="fixed inset-0 z-30">
      {/* token: 遮罩 rgba(29,27,36,0.38) */}
      <div className="absolute inset-0 bg-[rgba(29,27,36,0.38)]" onClick={onClose} />
      {/* token: 抽屉 bg_index_1/bg-layout #F5F5F5，阴影 -12px 0 32px rgba(30,24,48,0.12) */}
      <div className="absolute bottom-4 right-4 top-4 flex w-[600px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-2xl bg-[#F5F5F5] shadow-[-12px_0_32px_0_rgba(30,24,48,0.12)]">
        {/* 固定头部：bg-container #FFFFFF，底部分割线 token line_index_1/split #F0F0F0 */}
        <div className="shrink-0 border-b border-[#F0F0F0] bg-white px-4 pt-4">
          <div className="flex items-start gap-4">
            <button
              type="button"
              onClick={onClose}
              aria-label="返回"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[#F4F4F6] text-[#181818] hover:bg-[#E8F2FF]"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-base font-semibold leading-6 text-[#181818]">{task.title}</span>
                <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-[3px] text-xs leading-[18px] ${taskListStatusTagClass(task)}`}>
                  <span className="h-1 w-1 rounded-full bg-current" />
                  {columnTitleByStatus[task.status]}
                </span>
              </div>
              <div className="mt-2 truncate text-[11px] leading-4 text-[#8B8692]">
                所属项目 · {task.projectTitle || "-"}
              </div>
            </div>
            {canEdit ? (
              <button
                type="button"
                onClick={onEdit}
                className="flex h-8 shrink-0 items-center gap-2 rounded-md bg-[#FAFAFA] px-4 text-sm leading-[22px] text-[#181818] hover:bg-[#E8F2FF]"
              >
                <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-4 w-4" />
                编辑需求
              </button>
            ) : null}
          </div>
          {/* 摘要指标：需求负责人 / 累计工作量 / 是否需要开发 */}
          <div className="flex flex-col gap-3 pb-4 pl-10 pt-4">
            <div className="flex items-center">
              <div className="min-w-0 flex-1">
                <div className="text-xs leading-[18px] text-[#777777]">需求负责人</div>
                <div className="mt-1 flex items-center gap-2">
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#3069F9] text-[10px] font-semibold leading-[14px] text-white">
                    {task.owner.slice(0, 1)}
                  </span>
                  <span className="truncate text-sm font-semibold leading-[22px] text-[#181818]">
                    {task.owner}{task.teamName ? ` · ${task.teamName}` : ""}
                  </span>
                </div>
              </div>
              <div className="h-6 w-px shrink-0 bg-[#F0F0F0]" />
              <div className="min-w-0 flex-1 pl-4">
                <div className="text-xs leading-[18px] text-[#777777]">工作量（人天）</div>
                <div className="mt-1 truncate text-sm font-semibold leading-[22px] text-[#181818]">
                  {formatWorkload(task.workloadPersonDay)}
                </div>
              </div>
              <div className="h-6 w-px shrink-0 bg-[#F0F0F0]" />
              <div className="min-w-0 flex-1 pl-4">
                <div className="text-xs leading-[18px] text-[#777777]">是否需要开发</div>
                <div className="mt-1 truncate text-sm font-semibold leading-[22px] text-[#181818]">
                  {task.needsDevelopment ? "是" : "否"}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 滚动内容 */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="flex flex-col gap-4">
            {/* 需求周期 / 开发方 / 创建时间 / 需求结果卡 */}
            <div className="grid grid-cols-2 gap-x-4 gap-y-5 rounded-2xl bg-white p-4">
              <div>
                <div className="flex items-center gap-2">
                  <CalendarDays className="h-4 w-4 text-[#4B4B4B]" />
                  <span className="text-sm font-semibold leading-[22px] text-[#181818]">需求周期</span>
                </div>
                <p className="mt-2 text-sm leading-[22px] text-[#4B4B4B]">{periodText}</p>
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <Code2 className="h-4 w-4 text-[#4B4B4B]" />
                  <span className="text-sm font-semibold leading-[22px] text-[#181818]">开发方</span>
                </div>
                <p className="mt-2 text-sm leading-[22px] text-[#4B4B4B]">
                  {task.needsDevelopment ? developmentSourceLabel(task.developmentSource) : "-"}
                </p>
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <Clock3 className="h-4 w-4 text-[#4B4B4B]" />
                  <span className="text-sm font-semibold leading-[22px] text-[#181818]">创建时间</span>
                </div>
                <p className="mt-2 text-sm leading-[22px] text-[#4B4B4B]">{formatDateTimeLabel(task.createdAt)}</p>
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <CircleCheck className="h-4 w-4 text-[#4B4B4B]" />
                  <span className="text-sm font-semibold leading-[22px] text-[#181818]">需求结果</span>
                </div>
                <p className="mt-2 text-sm leading-[22px] text-[#4B4B4B]">{emptyMetricText(task.taskResult)}</p>
              </div>
            </div>
            {/* 需求描述卡 */}
            <div className="rounded-2xl bg-white p-4">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#4B4B4B]" />
                <span className="text-sm font-semibold leading-[22px] text-[#181818]">需求描述</span>
              </div>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#4B4B4B]">
                {task.taskDescription?.trim() ? <LinkifiedText text={task.taskDescription.trim()} /> : "暂无需求描述"}
              </p>
            </div>
            {/* 需求目标卡 */}
            <div className="rounded-2xl bg-white p-4">
              <div className="flex items-center gap-2">
                <Target className="h-4 w-4 text-[#4B4B4B]" />
                <span className="text-sm font-semibold leading-[22px] text-[#181818]">需求目标</span>
              </div>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#4B4B4B]">
                {(() => {
                  const goal = task.description?.trim() || task.expectedOutcome?.trim();
                  return goal ? <LinkifiedText text={goal} /> : "暂无需求目标";
                })()}
              </p>
            </div>

            {/* 交付与复盘卡 */}
            <div className="rounded-2xl bg-white p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <CircleCheck className="h-[13px] w-[13px] text-[#29A35A]" />
                  <span className="text-sm font-semibold leading-[22px] text-[#181818]">交付与复盘</span>
                </div>
                {task.taskResult ? (
                  <span className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold leading-4 ${taskResultTagClass(task.taskResult)}`}>
                    {task.taskResult}
                  </span>
                ) : null}
              </div>
              <div className="mt-3.5">
                <div className="text-xs font-medium leading-4 text-[#918C98]">需求执行概况</div>
                <p className="mt-1.5 whitespace-pre-wrap break-words text-[13px] leading-[21px] text-[#5B5661]">
                  {task.executionSummary?.trim() || "-"}
                </p>
              </div>
              {/* 完成时间栏：token info_index_1/info-bg #E8F2FF */}
              <div className="mt-3.5 flex items-center justify-between rounded-lg bg-[#E8F2FF] p-2">
                <span className="flex items-center gap-2 text-sm leading-[22px] text-[#3069F9]">
                  <CalendarDays className="h-4 w-4" />
                  完成时间
                </span>
                <span className="text-sm font-medium leading-[22px] text-[#3B3742]">{formatDateTimeLabel(task.completedAt)}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * 价值跟踪详情抽屉（沿用需求详情抽屉样式，无单独设计稿）。
 * 头部：项目名+状态、所属目标、项目负责人/完成时间；
 * 内容：项目价值指标卡（跟踪状态/价值判断/累计工作量、首版上线时间/首版完成度/工作量、预期收益、实际收益、其他成本）+ 跟踪记录卡。
 */
function ValueTrackDetailDrawer({
  project,
  canManageValueTracking,
  onClose,
  onEditValueOverview,
  onEditValueTrack,
}: {
  project: ProjectWorkspaceItem;
  canManageValueTracking: boolean;
  onClose: () => void;
  onEditValueOverview: () => void;
  onEditValueTrack: (track: ProjectWorkspaceValueTrackItem) => void;
}) {
  const summary = project.valueTrackSummary;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    // z-30：低于编辑弹窗（Dialog z-40），编辑时抽屉保持打开、弹窗覆盖在上层，取消/保存后回到抽屉
    <div className="fixed inset-0 z-30">
      {/* token: 遮罩 rgba(29,27,36,0.38) */}
      <div className="absolute inset-0 bg-[rgba(29,27,36,0.38)]" onClick={onClose} />
      {/* token: 抽屉 bg_index_1/bg-layout #F5F5F5，阴影 -12px 0 32px rgba(30,24,48,0.12) */}
      <div className="absolute bottom-4 right-4 top-4 flex w-[600px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-2xl bg-[#F5F5F5] shadow-[-12px_0_32px_0_rgba(30,24,48,0.12)]">
        {/* 固定头部 */}
        <div className="shrink-0 border-b border-[#F0F0F0] bg-white px-4 pt-4">
          <div className="flex items-start gap-4">
            <button
              type="button"
              onClick={onClose}
              aria-label="返回"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[#F4F4F6] text-[#181818] hover:bg-[#E8F2FF]"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-base font-semibold leading-6 text-[#181818]">{project.title}</span>
                <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-[3px] text-xs leading-[18px] ${projectStatusTagClass[project.status]}`}>
                  <span className="h-1 w-1 rounded-full bg-current" />
                  {projectTitleByStatus[project.status]}
                </span>
              </div>
              <div className="mt-2 truncate text-[11px] leading-4 text-[#8B8692]">
                所属目标 · {project.productGoals.length ? project.productGoals.map((goal) => goal.title).join("、") : "未关联目标"}
              </div>
            </div>
          </div>
          {/* 摘要指标：第一行 负责人/项目周期/累计工作量，第二行 是否开发/上线时间/完成时间 */}
          <div className="flex flex-col gap-3 pb-4 pl-10 pt-4">
            <div className="flex items-center">
              <div className="min-w-0 flex-1">
                <div className="text-xs leading-[18px] text-[#777777]">项目负责人</div>
                <div className="mt-1 flex items-center gap-2">
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#3069F9] text-[10px] font-semibold leading-[14px] text-white">
                    {project.owner.slice(0, 1)}
                  </span>
                  <span className="truncate text-sm font-semibold leading-[22px] text-[#181818]">
                    {project.owner}{project.teamName ? ` · ${project.teamName}` : ""}
                  </span>
                </div>
              </div>
              <div className="h-6 w-px shrink-0 bg-[#F0F0F0]" />
              <div className="min-w-0 flex-1 pl-4">
                <div className="text-xs leading-[18px] text-[#777777]">项目周期</div>
                <div className="mt-1 truncate text-sm font-semibold leading-[22px] text-[#181818]">
                  {formatListQuarterRange(project.startQuarter, project.endQuarter)}
                </div>
              </div>
              <div className="h-6 w-px shrink-0 bg-[#F0F0F0]" />
              <div className="min-w-0 flex-1 pl-4">
                <div className="text-xs leading-[18px] text-[#777777]">累计工作量（人天）</div>
                <div className="mt-1 truncate text-sm font-semibold leading-[22px] text-[#181818]">
                  {formatWorkload(project.workloadPersonDay)}
                </div>
              </div>
            </div>
            <div className="flex items-center">
              <div className="min-w-0 flex-1">
                <div className="text-xs leading-[18px] text-[#777777]">是否开发项目</div>
                <div className="mt-1 truncate text-sm font-semibold leading-[22px] text-[#181818]">{project.needsDevelopment ? "是" : "否"}</div>
              </div>
              <div className="h-6 w-px shrink-0 bg-[#F0F0F0]" />
              <div className="min-w-0 flex-1 pl-4">
                <div className="text-xs leading-[18px] text-[#777777]">上线时间</div>
                <div className="mt-1 truncate text-sm font-semibold leading-[22px] text-[#181818]">{formatDateTimeLabel(project.launchedAt)}</div>
              </div>
              <div className="h-6 w-px shrink-0 bg-[#F0F0F0]" />
              <div className="min-w-0 flex-1 pl-4">
                <div className="text-xs leading-[18px] text-[#777777]">完成时间</div>
                <div className="mt-1 truncate text-sm font-semibold leading-[22px] text-[#181818]">{formatDateTimeLabel(project.completedAt)}</div>
              </div>
            </div>
          </div>
        </div>

        {/* 滚动内容：预期收益卡 + 统一一张「价值跟踪」大卡（版式与项目抽屉的价值跟踪 Tab 一致） */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="flex flex-col gap-4">
            {/* 预期收益卡 */}
            <div className="rounded-2xl bg-white p-4">
              <div className="flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-[#4B4B4B]" />
                <span className="text-sm font-semibold leading-[22px] text-[#181818]">预期收益</span>
              </div>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#4B4B4B]">
                {project.expectedOutcome?.trim() || "-"}
              </p>
            </div>
            {/* 价值跟踪大卡 */}
            <div className="rounded-2xl bg-white p-4">
            <div className="text-sm font-semibold leading-[22px] text-[#181818]">价值跟踪</div>
            <div className="mt-3 flex items-center gap-2">
              <span className="text-xs leading-[18px] text-[#777777]">跟踪状态</span>
              <span className="text-sm font-semibold leading-[22px] text-[#181818]">{summary.status}</span>
              <div className="flex-1" />
              {canManageValueTracking ? (
                <button
                  type="button"
                  onClick={onEditValueOverview}
                  title="编辑项目价值"
                  aria-label="编辑项目价值"
                  className="flex h-[26px] w-[26px] items-center justify-center rounded bg-[#F5F6F8] hover:bg-[#E8F2FF]"
                >
                  <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <div className={`rounded-xl p-3 ${valueJudgementTone(summary.judgement).box}`}>
                <div className="text-xs leading-[18px] text-[#777777]">价值判断</div>
                <div className={`mt-1 text-sm font-semibold leading-[22px] ${valueJudgementTone(summary.judgement).text}`}>
                  {valueJudgementLabel(summary.judgement)}
                </div>
              </div>
              <div className="rounded-xl bg-[#F7F8FA] p-3">
                <div className="text-xs leading-[18px] text-[#777777]">首版完成度</div>
                <div className="mt-1 text-sm font-semibold leading-[22px] text-[#181818]">
                  {formatCompletionPercent(summary.firstVersionCompletionPercent)}
                  {summary.totalWorkloadPersonDay !== null ? (
                    <span className="ml-1 text-xs font-normal text-[#777777]">
                      （{formatWorkload(summary.firstVersionWorkloadPersonDay)}/{formatWorkload(summary.postLaunchIterationWorkloadPersonDay)}/{formatWorkload(summary.totalWorkloadPersonDay)}）
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
            <div className="mt-3 rounded-xl bg-[#F7F8FA] p-3">
              <div className="text-xs leading-[18px] text-[#777777]">实际收益</div>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#181818]">{summary.actualValue?.trim() || "-"}</p>
            </div>
            <div className="mt-3 rounded-xl bg-[#F7F8FA] p-3">
              <div className="text-xs leading-[18px] text-[#777777]">其他成本</div>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#181818]">{project.otherCost?.trim() || "-"}</p>
            </div>
            {/* 跟踪过程：标题 + 右侧横线 */}
            <div className="mt-4 flex items-center gap-3">
              <span className="shrink-0 text-sm font-semibold leading-[22px] text-[#181818]">跟踪过程</span>
              <div className="h-px flex-1 bg-[#F0F0F0]" />
            </div>
            <div className="mt-3 flex flex-col gap-4">
              {project.valueTracks.length ? (
                project.valueTracks.map((track) => (
                  <div key={track.id} className="rounded-xl bg-[#FAFAFA] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-sm font-medium leading-[22px] text-[#181818]">{track.periodLabel}</span>
                        <ListStatusTag
                          label={VALUE_TRACK_TASK_STATE_LABELS[track.taskState] ?? track.taskState}
                          className={VALUE_TRACK_TASK_STATE_CLASS[track.taskState] ?? "bg-[#F5F5F5] text-[#777777]"}
                        />
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="text-xs leading-[18px] text-[#777777]">{formatDateTimeLabel(track.trackedAt)}</span>
                        {canManageValueTracking ? (
                          <button
                            type="button"
                            onClick={() => onEditValueTrack(track)}
                            title="编辑跟踪记录"
                            aria-label={`编辑${track.periodLabel}`}
                            className="flex h-[26px] w-[26px] items-center justify-center rounded bg-white hover:bg-[#E8F2FF]"
                          >
                            <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-3.5 w-3.5" />
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {track.periodStartAt && track.checkpointAt ? (
                      <div className="mt-1 text-xs leading-[18px] text-[#777777]">
                        跟踪周期 {formatDateTimeLabel(track.periodStartAt)} ~ {formatDateTimeLabel(track.checkpointAt)}
                      </div>
                    ) : null}
                    <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#777777]">
                      {track.trackingResult?.trim() || "待填写跟踪结果"}
                    </p>
                    {track.followUpOptimization?.trim() ? (
                      <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#777777]">
                        <span className="text-[#4B4B4B]">后续优化：</span>
                        {track.followUpOptimization}
                      </p>
                    ) : null}
                    {track.actualValue?.trim() || valueJudgementLabel(track.valueJudgement) !== "-" ? (
                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs leading-[18px] text-[#777777]">
                        {track.actualValue?.trim() ? <span>实际收益：{track.actualValue}</span> : null}
                        {valueJudgementLabel(track.valueJudgement) !== "-" ? <span>价值判断：{valueJudgementLabel(track.valueJudgement)}</span> : null}
                      </div>
                    ) : null}
                  </div>
                ))
              ) : (
                <p className="py-6 text-center text-sm text-[#777777]">暂无跟踪记录</p>
              )}
            </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function ProjectTreeTable({
  projects,
  expandedProjectId,
  activePanel,
  canCreateTask,
  canCreateValueTrack,
  canManageProjectAndValueTracking,
  canManageProductTask,
  canBackfill,
  canEditTerminalProjectWork,
  onToggleExpand,
  onSwitchPanel,
  onCreateTask,
  onCreateValueTrack,
  onBackfill,
  onViewDetail,
  onEditProject,
  onDeleteProject,
  onEditTask,
  onDeleteTask,
  onViewTask,
  onEditValueTrack,
}: {
  projects: ProjectWorkspaceItem[];
  expandedProjectId: string | null;
  activePanel: Props["data"]["workspaceFilters"]["projectPanel"];
  canCreateTask: boolean;
  canCreateValueTrack: boolean;
  canManageProjectAndValueTracking: boolean;
  canManageProductTask: boolean;
  canBackfill: boolean;
  canEditTerminalProjectWork: boolean;
  onToggleExpand: (projectId: string) => void;
  onSwitchPanel: (panel: Props["data"]["workspaceFilters"]["projectPanel"]) => void;
  onCreateTask: (projectId: string) => void;
  onCreateValueTrack: (projectId: string) => void;
  onBackfill: (project: ProjectWorkspaceItem) => void;
  onViewDetail: (project: ProjectWorkspaceItem) => void;
  onEditProject: (project: ProjectWorkspaceItem) => void;
  onDeleteProject: (project: ProjectWorkspaceItem) => void;
  onEditTask: (task: ProjectWorkspaceTaskItem) => void;
  onDeleteTask: (task: ProjectWorkspaceTaskItem) => void;
  onViewTask: (task: ProjectWorkspaceTaskItem) => void;
  onEditValueTrack: (track: ProjectWorkspaceValueTrackItem) => void;
}) {
  const { sort, toggleSort } = useListSort();
  // 横向滚动时第一列（名称）固定：pingLeft 控制左侧阴影（与目标/需求/价值跟踪列表同模式）
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pingLeft, setPingLeft] = useState(false);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      setPingLeft(el.scrollLeft > 1);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [projects.length]);
  const sortedProjects = useMemo(() => {
    if (!sort) return projects;
    const compare = (a: ProjectWorkspaceItem, b: ProjectWorkspaceItem): number => {
      switch (sort.field) {
        case "title":
          return compareSortStrings(a.title, b.title, sort.dir);
        case "goal":
          return compareSortStrings(a.productGoals[0]?.title, b.productGoals[0]?.title, sort.dir);        case "owner":
          return compareSortStrings(a.owner, b.owner, sort.dir);
        case "workload":
          return compareSortNumbers(a.workloadPersonDay, b.workloadPersonDay, sort.dir);
        case "status":
          return compareSortRanks(a.status, b.status, projectStatusSortRank, sort.dir);
        case "period": {
          const byStart = compareSortNumbers(quarterStartMonthIndex(a.startQuarter), quarterStartMonthIndex(b.startQuarter), sort.dir);
          if (byStart !== 0) return byStart;
          return compareSortNumbers(quarterStartMonthIndex(a.endQuarter), quarterStartMonthIndex(b.endQuarter), sort.dir);
        }
        case "launchedAt":
          return compareSortDates(a.launchedAt, b.launchedAt, sort.dir);
        case "needsDev":
          return compareSortNumbers(Number(a.needsDevelopment === true), Number(b.needsDevelopment === true), sort.dir);
        case "completedAt":
          return compareSortDates(a.completedAt, b.completedAt, sort.dir);
        default:
          return 0;
      }
    };
    return [...projects].sort(compare);
  }, [projects, sort]);
  return (
    <div ref={scrollRef} className="h-full min-h-0 overflow-auto rounded-2xl bg-white">
      <div className={`${projectTreeRowClass} sticky top-0 z-10 h-11 min-w-[1280px] items-center border-b border-[#F0F0F0] bg-white text-sm leading-[22px] text-[#4B4B4B]`}>
        <div className={`sticky left-0 top-0 z-30 -ml-4 flex items-center overflow-visible bg-white pl-4 ${pingLeft ? goalStickyNameShadow : ""}`}><SortableHeader field="title" label="项目名称" sort={sort} onToggle={toggleSort} /></div>
        <div className="whitespace-nowrap"><SortableHeader field="goal" label="所属目标" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="owner" label="负责人" sort={sort} onToggle={toggleSort} /></div>
        <div className="whitespace-nowrap text-right"><SortableHeader field="workload" label="工作量(人天)" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="status" label="项目状态" sort={sort} onToggle={toggleSort} /></div>
        <div className="whitespace-nowrap"><SortableHeader field="needsDev" label="是否需要开发" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="period" label="周期" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="launchedAt" label="上线时间" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="completedAt" label="完成时间" sort={sort} onToggle={toggleSort} /></div>
        <div className="text-right">操作</div>
      </div>
      <div className="min-w-[1280px]">
        {sortedProjects.map((project) => {
          const expanded = project.id === expandedProjectId;
          return (
            <div key={project.id}>
              <div
                className={`${projectTreeRowClass} cursor-pointer items-center border-b border-[#F0F0F0] py-3 transition-colors duration-300 ${expanded ? "bg-[#F7FAFF]" : "bg-white"}`}
                onClick={() => onViewDetail(project)}
              >
                <div className={`sticky left-0 z-10 -my-3 -ml-4 min-w-0 self-stretch overflow-visible py-3 pl-4 ${expanded ? "bg-[#F7FAFF]" : "bg-white"} ${pingLeft ? goalStickyNameShadow : ""}`}>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleExpand(project.id);
                    }}
                    className="flex max-w-full items-center gap-2 text-left"
                    aria-expanded={expanded}
                  >
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                      <img
                        src={expanded ? "/icons/caret-down-blue.png" : "/icons/caret-down-gray.png"}
                        alt=""
                        width={16}
                        height={16}
                        className={`h-4 w-4 transition-transform duration-300 ease-[cubic-bezier(0.4,0,0.2,1)] ${
                          expanded ? "rotate-0" : "-rotate-90"
                        }`}
                      />
                    </span>
                    <span
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] transition-colors duration-300 ${
                        expanded ? "bg-[#E8F2FF]" : "bg-[#F7F8FA]"
                      }`}
                    >
                      <img
                        src={expanded ? "/icons/project-folder-blue.png" : "/icons/project-folder.png"}
                        alt=""
                        width={13}
                        height={13}
                        className="h-[13px] w-[13px]"
                      />
                    </span>
                    <span className="min-w-0">
                      {/* 去掉描述行后与目标列表同字号 */}
                      <span className="block text-sm font-medium leading-[22px] text-[#181818]">{project.title}</span>
                    </span>
                  </button>
                </div>
                <div className="flex min-w-0 flex-col items-start gap-1">
                  {project.productGoals.length ? (
                    project.productGoals.slice(0, 2).map((goal) => (
                      <span key={goal.id} className="max-w-full truncate rounded bg-[#F5F5F5] px-2 py-[3px] text-xs leading-[18px] text-[#181818]">
                        {goal.title}
                      </span>
                    ))
                  ) : (
                    <span className="max-w-full truncate rounded bg-[#FFECE8] px-2 py-[3px] text-xs leading-[18px] text-[#F53F3F]">未关联目标</span>
                  )}
                </div>
                <div className="text-sm leading-[22px] text-[#4B4B4B]">{project.owner}</div>
                <div className="text-right text-sm leading-[22px] text-[#4B4B4B]">{project.workloadPersonDay ?? "-"}</div>
                <div>
                  <ListStatusTag label={projectTitleByStatus[project.status]} className={projectStatusTagClass[project.status]} />
                </div>
                {/* 「是」用蓝色（同「进行中」），「否」同「未启动」样式 */}
                <div>
                  <ListStatusTag
                    label={project.needsDevelopment ? "是" : "否"}
                    className={projectStatusTagClass[project.needsDevelopment ? "IN_PROGRESS" : "NOT_STARTED"]}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2 text-sm leading-[22px] text-[#4B4B4B]">
                  <span>{formatListQuarterRange(project.startQuarter, project.endQuarter)}</span>
                  {project.remainingWeeksLabel ? (
                    <span
                      className={`inline-flex h-6 items-center rounded-full px-2 text-xs leading-[18px] ${project.remainingWeeksLabel.startsWith("逾期") ? "bg-[#FFECE8] text-[#F53F3F]" : "bg-[#FFF7E8] text-[#FF7D00]"}`}
                    >
                      {project.remainingWeeksLabel}
                    </span>
                  ) : null}
                </div>
                <div className="text-sm leading-[22px] text-[#4B4B4B]">{formatDateTimeLabel(project.launchedAt)}</div>
                <div className="text-sm leading-[22px] text-[#4B4B4B]">{formatDateTimeLabel(project.completedAt)}</div>
                <div className="flex items-center justify-end" onClick={(event) => event.stopPropagation()}>
                  <ProjectListActionButtons
                    canCreate={
                      // 项目 tab 的新增入口受项目状态约束：已完成/已关闭不再显示加号
                      projectAllowsNewRequirement(project.status) && (
                        activePanel === "value"
                          ? canCreateValueTrack && Boolean(project.launchedAt) && project.valueTrackSummary.trackCount < 2
                          : canCreateTask
                      )
                    }
                    canManage={canManageProjectAndValueTracking && (projectAllowsNewRequirement(project.status) || projectAllowsEditTerminal(project.status, canEditTerminalProjectWork))}
                    canEdit={canManageProjectAndValueTracking && (projectAllowsNewRequirement(project.status) || projectAllowsEditTerminal(project.status, canEditTerminalProjectWork))}
                    onCreate={() => {
                      if (activePanel === "value" && canCreateValueTrack) {
                        onCreateValueTrack(project.id);
                        return;
                      }
                      if (canCreateTask && projectAllowsNewRequirement(project.status)) {
                        onCreateTask(project.id);
                      }
                    }}
                    onEdit={() => onEditProject(project)}
                    onDelete={() => onDeleteProject(project)}
                    onBackfill={
                      canBackfill && project.needsDevelopment === true && project.status === "COMPLETED"
                        ? () => onBackfill(project)
                        : undefined
                    }
                  />
                </div>
              </div>
              <ProjectTreeCollapse open={expanded}>
                <ProjectExpandedPanel
                  project={project}
                  activePanel={activePanel}
                  canCreateTask={canCreateTask && projectAllowsNewRequirement(project.status)}
                  canCreateValueTrack={canCreateValueTrack}
                  canManageProjectAndValueTracking={canManageProjectAndValueTracking}
                  canManageProductTask={canManageProductTask}
                  canEditTerminalProjectWork={canEditTerminalProjectWork}
                  onSwitchPanel={onSwitchPanel}
                  onCreateTask={() => onCreateTask(project.id)}
                  onCreateValueTrack={() => onCreateValueTrack(project.id)}
                  onEditTask={onEditTask}
                  onDeleteTask={onDeleteTask}
                  onViewTask={onViewTask}
                  onEditValueTrack={onEditValueTrack}
                />
              </ProjectTreeCollapse>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function GoalNavCard({
  goal,
  active,
  onSelect,
}: {
  goal: Props["data"]["goalNavigationItems"][number];
  active: boolean;
  onSelect: () => void;
}) {
  const compactRef = useRef<HTMLDivElement>(null);
  const statsRef = useRef<HTMLDivElement>(null);
  const enableTransition = useRef(false);
  const [bodyHeight, setBodyHeight] = useState<number>();

  useLayoutEffect(() => {
    const nextHeight = active
      ? statsRef.current?.scrollHeight
      : compactRef.current?.scrollHeight;
    if (nextHeight) {
      setBodyHeight(nextHeight);
    }
  }, [active, goal.projectCount, goal.taskCount, goal.title]);

  useLayoutEffect(() => {
    if (bodyHeight != null) {
      enableTransition.current = true;
    }
  }, [bodyHeight]);

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`w-full rounded-xl border bg-white px-3.5 py-3.5 text-left transition-[border-color,box-shadow] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)] ${
        active
          ? "border-[#3069F9] shadow-[0px_6px_16px_0px_rgba(47,107,255,0.12)]"
          : "border-[#E5E6EB] hover:border-[#3069F9]"
      }`}
    >
      <div className="text-sm font-medium text-[#181818]">{goal.title}</div>
      <div
        className={`relative overflow-hidden ${
          enableTransition.current ? "transition-[height] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]" : ""
        }`}
        style={{ height: bodyHeight }}
      >
        <div
          ref={compactRef}
          className={`absolute inset-x-0 top-0 pt-1 text-xs text-[#777777] transition-opacity duration-300 ease-[cubic-bezier(0.4,0,0.2,1)] ${
            active ? "pointer-events-none opacity-0" : "opacity-100"
          }`}
        >
          {goal.projectCount} 项目 · {goal.taskCount} 需求
        </div>
        <div
          ref={statsRef}
          className={`absolute inset-x-0 top-0 flex gap-2 pt-2.5 transition-opacity duration-300 ease-[cubic-bezier(0.4,0,0.2,1)] ${
            active ? "opacity-100" : "pointer-events-none opacity-0"
          }`}
        >
          <div className="flex min-w-0 flex-1 flex-col justify-center gap-[2px] rounded-[8px] bg-[#FAFAFA] px-2 py-1">
            <div className="text-[14px] font-medium leading-[22px] text-[#181818]">{goal.projectCount}</div>
            <div className="text-xs leading-[18px] text-[#777777]">关联项目</div>
          </div>
          <div className="flex min-w-0 flex-1 flex-col justify-center gap-[2px] rounded-[8px] bg-[#FAFAFA] px-2 py-1">
            <div className="text-[14px] font-medium leading-[22px] text-[#181818]">{goal.taskCount}</div>
            <div className="text-xs leading-[18px] text-[#777777]">项目需求</div>
          </div>
        </div>
      </div>
    </button>
  );
}


function ValueListTable({
  projects,
  canManage,
  canCreateTrack,
  onViewDetail,
  onEdit,
  onCreateTrack,
  onEditTrack,
}: {
  projects: ProjectWorkspaceItem[];
  canManage: boolean;
  canCreateTrack: boolean;
  onViewDetail: (project: ProjectWorkspaceItem) => void;
  onEdit: (project: ProjectWorkspaceItem) => void;
  onCreateTrack: (project: ProjectWorkspaceItem) => void;
  onEditTrack: (track: ProjectWorkspaceValueTrackItem) => void;
}) {
  const { sort, toggleSort } = useListSort();
  const sortedProjects = useMemo(() => {
    if (!sort) return projects;
    const compare = (a: ProjectWorkspaceItem, b: ProjectWorkspaceItem): number => {
      switch (sort.field) {
        case "title":
          return compareSortStrings(a.title, b.title, sort.dir);
        case "owner":
          return compareSortStrings(a.owner, b.owner, sort.dir);
        case "completion":
          return compareSortNumbers(a.valueTrackSummary.firstVersionCompletionPercent, b.valueTrackSummary.firstVersionCompletionPercent, sort.dir);
        case "workload":
          return compareSortNumbers(a.valueTrackSummary.totalWorkloadPersonDay, b.valueTrackSummary.totalWorkloadPersonDay, sort.dir);
        case "expectedOutcome":
          return compareSortStrings(a.expectedOutcome, b.expectedOutcome, sort.dir);
        case "actualValue":
          return compareSortStrings(a.valueTrackSummary.actualValue, b.valueTrackSummary.actualValue, sort.dir);
        case "trackStatus":
          return compareSortRanks(a.valueTrackSummary.status, b.valueTrackSummary.status, trackStatusSortRank, sort.dir);
        case "judgement":
          return compareSortRanks(a.valueTrackSummary.judgement, b.valueTrackSummary.judgement, valueJudgementSortRank, sort.dir);
        case "status":
          return compareSortRanks(a.status, b.status, projectStatusSortRank, sort.dir);
        case "launchedAt":
          return compareSortDates(a.launchedAt, b.launchedAt, sort.dir);
        default:
          return 0;
      }
    };
    return [...projects].sort(compare);
  }, [projects, sort]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pingLeft, setPingLeft] = useState(false);
  const [pingRight, setPingRight] = useState(false);
  const [expandedProjectId, setExpandedProjectId] = useState<string | null>(null);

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
  }, [projects.length]);

  return (
    <div ref={scrollRef} className="h-full min-h-0 overflow-auto rounded-2xl bg-white">
      <div className={`${valueListRowClass} sticky top-0 z-20 h-11 min-w-[1360px] items-center border-b border-[#F0F0F0] bg-white text-sm leading-[22px] text-[#4B4B4B]`}>
        <div className={`sticky left-0 top-0 z-30 flex h-11 items-center overflow-visible border-b border-[#F0F0F0] bg-white pl-4 ${pingLeft ? goalStickyNameShadow : ""}`}>
          <SortableHeader field="title" label="项目名称" sort={sort} onToggle={toggleSort} />
        </div>
        <div><SortableHeader field="owner" label="负责人" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="completion" label="首版完成度" sort={sort} onToggle={toggleSort} /></div>
        <div className="flex flex-col whitespace-nowrap leading-[18px]">
          <SortableHeader
            field="workload"
            label={<span className="flex flex-col"><span>开发工作量</span><span className="text-xs text-[#999999]">（首版/迭代/合计）</span></span>}
            sort={sort}
            onToggle={toggleSort}
          />
        </div>
        <div><SortableHeader field="expectedOutcome" label="预期收益" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="actualValue" label="实际收益" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="trackStatus" label="跟踪状态" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="judgement" label="价值判断" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="status" label="项目状态" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="launchedAt" label="上线时间" sort={sort} onToggle={toggleSort} /></div>
        <div className={`sticky right-0 top-0 z-30 flex h-11 items-center justify-end overflow-visible border-b border-[#F0F0F0] bg-white pr-4 text-right ${pingRight ? goalStickyActionShadow : ""}`}>操作</div>
      </div>
      <div className="min-w-[1360px]">
        {sortedProjects.map((project) => {
          const judgement = project.valueTrackSummary.judgement;
          const judgementClass = valueJudgementTagClass(judgement);
          const summary = project.valueTrackSummary;
          const expanded = expandedProjectId === project.id;
          return (
            <div key={project.id} className="border-b border-[#F2F3F5]">
            <div
              className={`${valueListRowClass} cursor-pointer items-center py-3 transition-colors duration-300 ${expanded ? "bg-[#F7FAFF]" : "bg-white"}`}
              onClick={() => onViewDetail(project)}
            >
              <div className={`flex items-center gap-1 break-words text-sm font-medium leading-[22px] text-[#181818] ${goalStickyNameClass} ${expanded ? "!bg-[#F7FAFF]" : ""} ${pingLeft ? goalStickyNameShadow : ""}`}>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    setExpandedProjectId(expanded ? null : project.id);
                  }}
                  className="flex h-4 w-4 shrink-0 items-center justify-center"
                  aria-expanded={expanded}
                  aria-label={expanded ? `收起${project.title}的跟踪快照` : `展开${project.title}的跟踪快照`}
                >
                  <img
                    src={expanded ? "/icons/caret-down-blue.png" : "/icons/caret-down-gray.png"}
                    alt=""
                    width={16}
                    height={16}
                    className={`h-4 w-4 transition-transform duration-300 ease-[cubic-bezier(0.4,0,0.2,1)] ${expanded ? "rotate-0" : "-rotate-90"}`}
                  />
                </button>
                <span className="min-w-0 break-words">{project.title}</span>
              </div>
              <div className="text-sm leading-[22px] text-[#4B4B4B]">{project.owner}</div>
              <div className="text-sm leading-[22px] text-[#4B4B4B]">
                {formatCompletionPercent(summary.firstVersionCompletionPercent)}

              </div>
              <div className="text-sm leading-[22px] text-[#4B4B4B]">
                {summary.totalWorkloadPersonDay !== null
                  ? `${formatWorkload(summary.firstVersionWorkloadPersonDay)}/${formatWorkload(summary.postLaunchIterationWorkloadPersonDay)}/${formatWorkload(summary.totalWorkloadPersonDay)}`
                  : "-"}
              </div>
              <HoverCopy
                text={(project.expectedOutcome ?? "").trim()}
                className="line-clamp-3 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#4B4B4B]"
              >
                <LinkifiedText text={emptyMetricText(project.expectedOutcome)} />
              </HoverCopy>
              <HoverCopy
                text={(project.valueTrackSummary.actualValue ?? "").trim()}
                className="line-clamp-3 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#4B4B4B]"
              >
                <LinkifiedText text={emptyMetricText(project.valueTrackSummary.actualValue)} />
              </HoverCopy>
              <div className="flex flex-wrap items-center gap-1">
                <ListStatusTag label={project.valueTrackSummary.status} className={valueTrackListStatusTagClass(project.valueTrackSummary.status)} />
                {summary.overdue ? (
                  <ListStatusTag label="逾期待完成" className="bg-[#FFECE8] text-[#F53F3F]" />
                ) : null}
              </div>
              <div>
                {judgementClass ? (
                  <ListStatusTag label={valueJudgementLabel(judgement)} className={judgementClass} />
                ) : (
                  <span className="text-sm leading-[22px] text-[#4B4B4B]">-</span>
                )}
              </div>
              <div>
                <ListStatusTag label={projectTitleByStatus[project.status]} className={projectStatusTagClass[project.status]} />
              </div>
              <div className="text-sm leading-[22px] text-[#4B4B4B]">{formatDateTimeLabel(project.launchedAt)}</div>
              <div className={`flex items-center justify-end gap-3 ${goalStickyActionClass} ${expanded ? "!bg-[#F7FAFF]" : ""} ${pingRight ? goalStickyActionShadow : ""}`} onClick={(event) => event.stopPropagation()}>
                {canCreateTrack && project.launchedAt && project.valueTrackSummary.trackCount < 2 ? (
                  <button
                    type="button"
                    onClick={() => onCreateTrack(project)}
                    className="group flex h-[26px] w-[26px] items-center justify-center rounded hover:bg-[#E8F2FF]"
                    aria-label={`新增跟踪${project.title}`}
                  >
                    <img src="/icons/plus-outlined.png" alt="" width={16} height={16} className="h-4 w-4 group-hover:hidden" />
                    <img src="/icons/plus-outlined-blue.png" alt="" width={16} height={16} className="hidden h-4 w-4 group-hover:block" />
                  </button>
                ) : null}
                {canManage ? (
                  <button
                    type="button"
                    onClick={() => onEdit(project)}
                    className="group flex h-[26px] w-[26px] items-center justify-center rounded hover:bg-[#E8F2FF]"
                    aria-label={`编辑${project.title}`}
                  >
                    <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-4 w-4 group-hover:hidden" />
                    <img src="/icons/edit-outlined-blue.png" alt="" width={16} height={16} className="hidden h-4 w-4 group-hover:block" />
                  </button>
                ) : null}
              </div>
            </div>
            <ProjectTreeCollapse open={expanded}>
              <div className="bg-white">
                {project.valueTracks.length ? (
                  project.valueTracks.map((track) => (
                    <div key={track.id} className={`${valueListRowClass} items-center border-b border-[#F0F0F0] py-2 text-sm last:border-0`}>
                      <div className="sticky left-0 z-10 flex items-center gap-2 self-stretch bg-white pl-10">
                        <span className="font-medium text-[#3D3D3D]">
                          {track.checkpointAt
                            ? `${track.periodLabel}（${formatDateOnlyLabel(track.periodStartAt)} ~ ${formatDateOnlyLabel(track.checkpointAt)}）`
                            : track.periodLabel}
                        </span>
                      </div>
                      <div></div>
                      <div className="text-[#4B4B4B]">{formatCompletionPercent(track.firstVersionCompletionPercent)}</div>
                      <div className="text-[#4B4B4B]">
                        {formatWorkload(track.firstVersionWorkloadPersonDay)}/{formatWorkload(track.postLaunchIterationWorkloadPersonDay)}/{formatWorkload(track.totalWorkloadPersonDay)}
                      </div>
                      <div></div>
                      <HoverCopy
                        text={(track.actualValue ?? "").trim()}
                        className="line-clamp-3 whitespace-pre-wrap break-words text-sm leading-[22px] text-[#4B4B4B]"
                      >
                        <LinkifiedText text={emptyMetricText(track.actualValue)} />
                      </HoverCopy>
                      <div></div>
                      <div className="text-[#4B4B4B]">{track.valueJudgement ?? "-"}</div>
                      {/* 跟踪记录状态与父行「项目状态」同列展示 */}
                      <div>
                        <span className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${VALUE_TRACK_TASK_STATE_CLASS[track.taskState] ?? ""}`}>
                          {VALUE_TRACK_TASK_STATE_LABELS[track.taskState] ?? track.taskState}
                        </span>
                      </div>
                      <div className="text-xs text-[#999999]" title="填报时间">{formatTrackedAtLabel(track.trackedAt)}</div>
                      <div className="sticky right-0 z-10 flex items-center justify-end gap-3 self-stretch bg-white pr-4">
                        {canManage ? (
                          <>
                            <button
                              type="button"
                              onClick={() => onEditTrack(track)}
                              className="group flex h-[26px] w-[26px] items-center justify-center rounded hover:bg-[#E8F2FF]"
                              aria-label={`编辑${track.periodLabel}`}
                            >
                              <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-4 w-4 group-hover:hidden" />
                              <img src="/icons/edit-outlined-blue.png" alt="" width={16} height={16} className="hidden h-4 w-4 group-hover:block" />
                            </button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="py-3 pl-10 text-xs text-[#999999]">暂无跟踪快照，待项目上线后开始跟踪。</div>
                )}
              </div>
            </ProjectTreeCollapse>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TaskListTable({
  tasks,
  canManage,
  canEditTerminalProjectWork,
  onViewDetail,
  onEdit,
  onDelete,
}: {
  tasks: ProjectWorkspaceTaskItem[];
  canManage: boolean;
  canEditTerminalProjectWork: boolean;
  onViewDetail: (task: ProjectWorkspaceTaskItem) => void;
  onEdit: (task: ProjectWorkspaceTaskItem) => void;
  onDelete: (task: ProjectWorkspaceTaskItem) => void;
}) {
  const { sort, toggleSort } = useListSort();
  const sortedTasks = useMemo(() => {
    if (!sort) return tasks;
    const compare = (a: ProjectWorkspaceTaskItem, b: ProjectWorkspaceTaskItem): number => {
      switch (sort.field) {
        case "title":
          return compareSortStrings(a.title, b.title, sort.dir);
        case "project":
          return compareSortStrings(a.projectTitle, b.projectTitle, sort.dir);
        case "description":
          return compareSortStrings(a.expectedOutcome || a.description, b.expectedOutcome || b.description, sort.dir);
        case "owner":
          return compareSortStrings(a.owner, b.owner, sort.dir);
        case "workload":
          return compareSortNumbers(a.workloadPersonDay, b.workloadPersonDay, sort.dir);
        case "status":
          return compareSortRanks(a.status, b.status, workStatusSortRank, sort.dir);
        case "devSource":
          return compareSortStrings(a.needsDevelopment ? developmentSourceLabel(a.developmentSource) : "", b.needsDevelopment ? developmentSourceLabel(b.developmentSource) : "", sort.dir);
        case "period": {
          const byStart = compareSortDates(a.startDate, b.startDate, sort.dir);
          if (byStart !== 0) return byStart;
          return compareSortDates(a.endDate, b.endDate, sort.dir);
        }
        case "createdAt":
          return compareSortDates(a.createdAt, b.createdAt, sort.dir);
        case "completedAt":
          return compareSortDates(a.completedAt, b.completedAt, sort.dir);
        default:
          return 0;
      }
    };
    return [...tasks].sort(compare);
  }, [tasks, sort]);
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
  }, [tasks.length]);

  return (
    <div ref={scrollRef} className="h-full min-h-0 overflow-auto rounded-2xl bg-white">
      <div className={`${taskListRowClass} sticky top-0 z-20 h-11 min-w-[1280px] items-center border-b border-[#F0F0F0] bg-white text-sm leading-[22px] text-[#4B4B4B]`}>
        <div className={`sticky left-0 top-0 z-30 flex h-11 items-center overflow-visible border-b border-[#F0F0F0] bg-white pl-4 ${pingLeft ? goalStickyNameShadow : ""}`}>
          <SortableHeader field="title" label="需求名称" sort={sort} onToggle={toggleSort} />
        </div>
        <div><SortableHeader field="project" label="所属项目" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="owner" label="负责人" sort={sort} onToggle={toggleSort} /></div>
        <div className="whitespace-nowrap text-right">
          <SortableHeader field="workload" label="工作量(人天)" sort={sort} onToggle={toggleSort} />
        </div>
        <div><SortableHeader field="status" label="需求状态" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="devSource" label="开发方" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="period" label="周期" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="createdAt" label="创建时间" sort={sort} onToggle={toggleSort} /></div>
        <div><SortableHeader field="completedAt" label="完成时间" sort={sort} onToggle={toggleSort} /></div>
        <div className={`sticky right-0 top-0 z-30 flex h-11 items-center justify-end overflow-visible border-b border-[#F0F0F0] bg-white pr-4 text-right ${pingRight ? goalStickyActionShadow : ""}`}>操作</div>
      </div>
      <div className="min-w-[1280px]">
        {sortedTasks.map((task) => {
          const remain = task.remainingWeeksLabel;
          const remainOverdue = Boolean(remain?.startsWith("逾期"));
          return (
            <div
              key={task.id}
              className={`${taskListRowClass} cursor-pointer items-start border-b border-[#F2F3F5] bg-white py-3`}
              onClick={() => onViewDetail(task)}
            >
              <div className={`break-words text-sm font-medium leading-[22px] text-[#181818] ${goalStickyNameClass} ${pingLeft ? goalStickyNameShadow : ""}`}>{task.title}</div>
              <div className="min-w-0">
                {task.projectTitle ? (
                  <span className="rounded bg-[#F5F5F5] px-2 py-[3px] text-xs leading-[18px] text-[#181818]">{task.projectTitle}</span>
                ) : (
                  <span className="text-sm leading-[22px] text-[#4B4B4B]">-</span>
                )}
              </div>
              <div className="text-sm leading-[22px] text-[#4B4B4B]">{task.owner}</div>
              <div className="text-right text-sm leading-[22px] text-[#4B4B4B]">{task.workloadPersonDay ?? "-"}</div>
              <div>
                <ListStatusTag label={columnTitleByStatus[task.status]} className={taskListStatusTagClass(task)} />
              </div>
              <div>
                {task.needsDevelopment && task.developmentSource ? (
                  <span className={`rounded px-1.5 py-0.5 text-xs leading-[18px] ${developmentSourceTagClass(task.developmentSource)}`}>{developmentSourceLabel(task.developmentSource)}</span>
                ) : (
                  <span className="text-sm leading-[22px] text-[#4B4B4B]">-</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-sm leading-[22px] text-[#4B4B4B]">
                <span>{task.periodLabel || formatTaskPeriodText(task)}</span>
                {remain ? (
                  <span className={`inline-flex h-6 items-center rounded-full px-2 text-xs leading-[18px] ${remainOverdue ? "bg-[#FFECE8] text-[#F53F3F]" : "bg-[#FFF7E8] text-[#FF7D00]"}`}>
                    {remain}
                  </span>
                ) : null}
              </div>
              <div className="text-sm leading-[22px] text-[#4B4B4B]">{formatDateTimeLabel(task.createdAt)}</div>
              <div className="text-sm leading-[22px] text-[#4B4B4B]">{formatDateTimeLabel(task.completedAt)}</div>
              <div className={`flex items-center justify-end gap-3 ${goalStickyActionClass} ${pingRight ? goalStickyActionShadow : ""}`} onClick={(event) => event.stopPropagation()}>
                {canManage && workAllowsEdit(task.status, canEditTerminalProjectWork) ? (
                  <>
                    <button
                      type="button"
                      onClick={() => onEdit(task)}
                      className="group flex h-[26px] w-[26px] items-center justify-center rounded hover:bg-[#E8F2FF]"
                      aria-label={`编辑${task.title}`}
                    >
                      <img src="/icons/edit-outlined.png" alt="" width={16} height={16} className="h-4 w-4 group-hover:hidden" />
                      <img src="/icons/edit-outlined-blue.png" alt="" width={16} height={16} className="hidden h-4 w-4 group-hover:block" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(task)}
                      className="flex h-[26px] w-[26px] items-center justify-center rounded hover:bg-[#FFECE8]"
                      aria-label={`删除${task.title}`}
                    >
                      <img src="/icons/delete-outlined.png" alt="" width={16} height={16} className="h-4 w-4" />
                    </button>
                  </>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function QuarterlyWorkShell({
  data,
  canCreateProject,
  canCreateTask,
  canCreateValueTrack,
  canManageProjectAndValueTracking,
  canManageProductTask,
  canBackfillProjectRequirement,
  onUpdateFilters,
  onUpdateStatusFilters,
  onReleaseDetail,
  onCreateProject,
  onCreateTask,
  onCreateValueTrack,
  onBackfill,
  onViewProjectDetail,
  onEditProject,
  onDeleteProject,
  onViewTaskDetail,
  onEditTask,
  onDeleteTask,
  onViewValueDetail,
  onEditValueTrack,
  onEditValueOverview,
  onOpenOperationLogs,
  onViewTrack,
}: {
  data: Props["data"];
  canCreateProject: boolean;
  canCreateTask: boolean;
  canCreateValueTrack: boolean;
  canManageProjectAndValueTracking: boolean;
  canManageProductTask: boolean;
  canBackfillProjectRequirement: boolean;
  onUpdateFilters: (updates: Record<string, string | number | null>) => void;
  onUpdateStatusFilters: (statuses: readonly string[]) => void;
  /** 通知详情路由下切换目标/项目/需求/价值跟踪：回到完整列表 */
  onReleaseDetail?: (panel: WorkspaceEntityTab) => void;
  onCreateProject: (status: ProjectStatus) => void;
  onCreateTask: (projectId?: string) => void;
  onCreateValueTrack: (projectId?: string) => void;
  onBackfill: (project: ProjectWorkspaceItem) => void;
  onViewProjectDetail: (item: ProjectWorkspaceItem) => void;
  onEditProject: (item: ProjectWorkspaceItem) => void;
  onDeleteProject: (item: ProjectWorkspaceItem) => void;
  onViewTaskDetail: (item: ProjectWorkspaceTaskItem) => void;
  onEditTask: (item: ProjectWorkspaceTaskItem) => void;
  onDeleteTask: (item: ProjectWorkspaceTaskItem) => void;
  onViewValueDetail: (item: ProjectWorkspaceItem) => void;
  onEditValueTrack: (item: ProjectWorkspaceValueTrackItem) => void;
  onViewTrack: (item: ProjectWorkspaceValueTrackItem) => void;
  onEditValueOverview: (item: ProjectWorkspaceItem) => void;
  onOpenOperationLogs: () => void;
}) {
  const activeGoalId = data.workspaceFilters.goalId ?? "all";
  const [expandedGoalId, setExpandedGoalId] = useState(activeGoalId);
  // 目标 tab 已拆到「目标规划」菜单；误带 panel=goal/plan 时回落项目 tab（page.tsx 另有重定向兜底）
  const [entityTab, setEntityTab] = useState<WorkspaceEntityTab>(
    data.workspaceFilters.panel && data.workspaceFilters.panel !== "goal" && data.workspaceFilters.panel !== "plan"
      ? data.workspaceFilters.panel
      : "project",
  );
  const activeView = data.workspaceFilters.view === "list" ? "list" : "card";
  const [viewMode, setViewMode] = useState<"card" | "list">(activeView);
  const activeProjectPanel = data.workspaceFilters.projectPanel;
  const routerStatuses = data.workspaceFilters.status;
  // 本地镜像：点击先乐观更新，避免 URL 往返期间用旧选中集计算导致分支错乱；
  // 服务端新数据回来后同步（setTimeout 规避 effect 内同步 setState 的级联渲染告警）
  const [activeStatusesState, setActiveStatusesState] = useState(routerStatuses);
  useEffect(() => {
    const timer = window.setTimeout(() => setActiveStatusesState(routerStatuses), 0);
    return () => window.clearTimeout(timer);
  }, [routerStatuses]);
  const activeStatuses = activeStatusesState;
  const activeStatus = activeStatuses.length > 0 ? activeStatuses[0] : "all";
  const isProjectHome = entityTab === "project";
  const isTaskHome = entityTab === "task";
  const isValueHome = entityTab === "value";
  const bleedCardList = isTaskHome && activeView === "card";
  const [taskStatusFilter, setTaskStatusFilter] = useState<TaskStatusKey[]>([]);
  const [needsDevOnly, setNeedsDevOnly] = useState(false);
  const [valueStatusFilter, setValueStatusFilter] = useState<ValueStatusKey[]>([]);
  const [valueJudgementFilter, setValueJudgementFilter] = useState("");
  const projectStatusCounts = data.workspaceSummary.projectStatusCounts;
  const activeProjectId = data.workspaceFilters.projectId ?? "";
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
      (!selectedDepartmentId || member.departmentOrgNodeId === selectedDepartmentId)
      && (!secondLevelTeamValue || member.teamOrgNodeId === secondLevelTeamValue),
    ),
    [data.memberOptions, selectedDepartmentId, secondLevelTeamValue],
  );
  // 失效的筛选值（如不存在的 ID、跨部门的业务组/负责人）自动回收，避免叠加后查无数据
  const lastFilterResetRef = useRef("");
  useEffect(() => {
    let reset: Record<string, string | null> | null = null;
    if (selectedDepartmentId && !data.departments.some((department) => department.id === selectedDepartmentId)) {
      reset = { orgNodeId: null, teamId: "all", ownerId: "all" };
    } else if (secondLevelTeamValue && !secondLevelTeamOptions.some((team) => team.id === secondLevelTeamValue)) {
      reset = { teamId: "all", ownerId: "all" };
    } else if (data.workspaceFilters.ownerId && !scopedMemberOptions.some((member) => member.id === data.workspaceFilters.ownerId)) {
      reset = { ownerId: "all" };
    }
    if (!reset) {
      lastFilterResetRef.current = "";
      return;
    }
    const resetKey = JSON.stringify(reset);
    if (lastFilterResetRef.current === resetKey) return;
    lastFilterResetRef.current = resetKey;
    onUpdateFilters(reset);
  }, [selectedDepartmentId, secondLevelTeamValue, secondLevelTeamOptions, scopedMemberOptions, data.departments, data.workspaceFilters.ownerId, onUpdateFilters]);
  const taskItems = data.taskWorkspaceItems;
  const scopedTaskItems = useMemo(
    () => (needsDevOnly ? taskItems.filter((task) => task.needsDevelopment === true) : taskItems),
    [taskItems, needsDevOnly],
  );
  const taskCounts = useMemo(() => {
    const counts: Record<TaskStatusFilter, number> = {
      all: scopedTaskItems.length,
      IN_PROGRESS: 0,
      DELAYED: 0,
      NOT_STARTED: 0,
      COMPLETED: 0,
      CLOSED: 0,
    };
    for (const task of scopedTaskItems) {
      for (const { key } of taskStatusFilters) {
        if (key !== "all" && taskMatchesStatusFilters(task, [key])) counts[key] += 1;
      }
    }
    return counts;
  }, [scopedTaskItems]);
  const visibleTasks = useMemo(
    () => scopedTaskItems.filter((task) => taskMatchesStatusFilters(task, taskStatusFilter)),
    [scopedTaskItems, taskStatusFilter],
  );
  const projectFilterOptions = useMemo(() => {
    const titles = new Map<string, string>();
    for (const project of data.projectOptions) {
      titles.set(project.id, project.title);
    }
    for (const project of data.projectWorkspaceItems) {
      titles.set(project.id, project.title);
    }
    for (const task of data.taskWorkspaceItems) {
      titles.set(task.projectId, task.projectTitle);
    }
    return [
      { value: "", label: "全部项目" },
      ...[...titles.entries()].map(([value, label]) => ({ value, label })),
    ];
  }, [data.projectOptions, data.projectWorkspaceItems, data.taskWorkspaceItems]);
  const valueCounts = useMemo(() => {
    const scoped = data.valueWorkspaceItems.filter(
      (project) => project.valueTrackSummary.initialized
        && (!valueJudgementFilter || project.valueTrackSummary.judgement === valueJudgementFilter),
    );
    const counts: Record<ValueStatusFilter, number> = {
      all: scoped.length,
      观测中: 0,
      待观测: 0,
      已完成: 0,
    };
    for (const project of scoped) {
      const status = project.valueTrackSummary.status;
      if (status in counts) {
        counts[status as Exclude<ValueStatusFilter, "all">] += 1;
      }
    }
    return counts;
  }, [data.projectWorkspaceItems, valueJudgementFilter]);
  const visibleValueProjects = useMemo(
    () =>
      data.valueWorkspaceItems.filter((project) => {
        if (!project.valueTrackSummary.initialized) return false;
        if (valueStatusFilter.length > 0 && !valueStatusFilter.includes(project.valueTrackSummary.status as ValueStatusKey)) return false;
        if (valueJudgementFilter && project.valueTrackSummary.judgement !== valueJudgementFilter) return false;
        return true;
      }),
    [data.valueWorkspaceItems, valueJudgementFilter, valueStatusFilter],
  );

  useEffect(() => {
    setExpandedGoalId(activeGoalId);
  }, [activeGoalId]);
  useEffect(() => {
    setViewMode(activeView);
  }, [activeView]);
  // 项目列表默认全部收起，点击行首箭头展开需求/价值跟踪
  const [expandedProjectId, setExpandedProjectId] = useState<string | null>(null);
  const normalizedExpandedProjectId = data.projectWorkspaceItems.some((project) => project.id === expandedProjectId)
    ? expandedProjectId
    : null;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      if (isTaskHome) {
        if (canCreateTask) onCreateTask(activeProjectId || undefined);
        return;
      }
      if (isValueHome) return;
      if (canCreateProject) onCreateProject("NOT_STARTED");
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [activeProjectId, canCreateProject, canCreateTask, isTaskHome, isValueHome, onCreateProject, onCreateTask]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#F5F7F9]">
      <header className="shrink-0 bg-white px-4 pt-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl font-semibold leading-[36px] tracking-tight text-[#181818]">项目需求</h1>
            <p className="mt-2 text-sm leading-[22px] text-[#777777]">管理关联项目、项目需求与上线后价值跟踪，每周更新进展，延期自动预警</p>
          </div>
          <Button variant="ghost" size="sm" className="h-6 shrink-0 rounded px-2 text-sm text-[#181818]" onClick={onOpenOperationLogs}>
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
              onChange={(value) => onUpdateFilters({ orgNodeId: value || null, teamId: "all" })}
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
            onChange={(value) => onUpdateFilters({ teamId: value || "all" })}
            options={[
              { value: "", label: "全部业务组" },
              ...secondLevelTeamOptions.map((team) => ({ value: team.id, label: team.name })),
            ]}
          />
          <WorkspaceFilterSelect
            width={112}
            ariaLabel="年度"
            value={String(data.year)}
            onChange={(value) => onUpdateFilters(value === "all" ? { year: value, quarter: "all" } : { year: value })}
            options={[
              { value: "all", label: "全部" },
              ...data.availableYears.map((year) => ({ value: String(year), label: String(year) })),
            ]}
          />
          <WorkspaceFilterSelect
            width={112}
            ariaLabel="季度"
            disabled={data.year === "all"}
            value={String(data.quarter)}
            onChange={(value) => onUpdateFilters({ quarter: value })}
            options={[
              { value: "all", label: data.year === "all" ? "全部季度" : "全年" },
              ...data.availableQuarters.map((quarter) => ({ value: String(quarter), label: `Q${quarter}` })),
            ]}
          />
          <WorkspaceFilterSelect
            width={112}
            placeholderMuted
            searchable
            searchPlaceholder="搜索负责人"
            value={data.workspaceFilters.ownerId ?? ""}
            onChange={(value) => onUpdateFilters({ ownerId: value || "all" })}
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
            items={workspaceEntityTabs.filter((tab) => tab.key !== "goal")}
            onChange={(value) => {
              const nextTab = value as WorkspaceEntityTab;
              if (onReleaseDetail) {
                onReleaseDetail(nextTab);
                return;
              }
              setEntityTab(nextTab);
              if (nextTab === "task") {
                setTaskStatusFilter([]);
                setNeedsDevOnly(false);
                if (activeStatuses.length > 0) onUpdateFilters({ status: null });
              }
              if (nextTab === "value") {
                setValueStatusFilter([]);
                setValueJudgementFilter("");
                if (activeStatuses.length > 0) onUpdateFilters({ status: null });
              }
            }}
          />
          <div className="flex items-center gap-6">
            {(isProjectHome || isValueHome) ? (
              // 固定宽度 + 左对齐：字段名称位置不动，只有数值变化
              <span className="inline-block w-[210px] text-left text-sm leading-6 text-[#777777]">
                当前页首版完成度：<span className="font-semibold text-[#181818]">{(() => {
                  // 与价值跟踪列表同口径：只统计进入价值跟踪的项目（initialized），取可计算值的均值
                  const source = isValueHome ? visibleValueProjects : data.projectWorkspaceItems;
                  const percents = source
                    .filter((project) => project.valueTrackSummary.initialized)
                    .map((project) => project.valueTrackSummary.firstVersionCompletionPercent)
                    .filter((percent): percent is number => percent !== null);
                  if (percents.length === 0) return "-";
                  const avg = Math.round((percents.reduce((sum, percent) => sum + percent, 0) / percents.length) * 10) / 10;
                  return `${avg}%`;
                })()}</span>
              </span>
            ) : null}
            {(isProjectHome || isTaskHome) ? (
              // 固定宽度 + 左对齐：字段名称位置不动，只有数值变化
              <span className="inline-block w-[230px] text-left text-sm leading-6 text-[#777777]">
                当前页工作量总计：<span className="font-semibold text-[#181818]">{formatWorkload(Math.round((isProjectHome
                  ? data.projectWorkspaceItems.reduce((sum, project) => sum + (project.workloadPersonDay ?? 0), 0)
                  : visibleTasks.reduce((sum, task) => sum + (task.workloadPersonDay ?? 0), 0)) * 10) / 10)} 人天</span>
              </span>
            ) : null}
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
                    onUpdateFilters({ view: item.key });
                  }}
                  className={`relative z-10 px-4 text-sm leading-6 transition-colors duration-200 ${
                    viewMode === item.key ? "text-[#3069F9]" : "text-[#181818] hover:text-[#3069F9]"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </header>

      <div className={`grid min-h-0 flex-1 grid-cols-[228px_minmax(0,1fr)] gap-4 overflow-hidden px-4 ${(isProjectHome || isValueHome) && activeView === "card" ? "pr-0" : ""} ${bleedCardList ? "" : "py-4"}`}>
        <aside className={`flex min-h-0 flex-col overflow-hidden rounded-2xl bg-white ${bleedCardList ? "my-4" : ""}`}>
          <div className="shrink-0 px-4 pb-3 pt-5">
            <h2 className="text-sm font-medium leading-[22px] text-[rgba(0,0,0,0.85)]">
              {isTaskHome ? "需求" : isProjectHome ? "项目" : isValueHome ? "价值跟踪" : "目标"}
            </h2>
            <form
              className="mt-2 flex h-8 shrink-0 items-center gap-2 rounded-md bg-[#F5F7F9] px-2 text-sm"
              onSubmit={(event) => {
                event.preventDefault();
                const formData = new FormData(event.currentTarget);
                onUpdateFilters({ q: String(formData.get("q") ?? "") || null });
              }}
            >
              <Search className="h-4 w-4 text-[#777777]" />
              <input
                name="q"
                defaultValue={data.workspaceFilters.query}
                placeholder="搜索目标、项目、需求"
                className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-[#BDBDBD]"
              />
            </form>
            {isProjectHome ? (
              <div className="mt-2 flex items-center gap-2">
                <WorkspaceFilterSelect
                  width={96}
                  plain
                  value={activeGoalId === "all" ? "" : activeGoalId}
                  onChange={(value) => {
                    setExpandedGoalId(value || "all");
                    onUpdateFilters({ goalId: value || null });
                  }}
                  options={data.goalNavigationItems.map((goal) => ({
                    value: goal.isAll ? "" : goal.id,
                    label: goal.isAll ? "全部目标" : goal.title,
                  }))}
                />
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={data.workspaceFilters.needsDevOnly}
                  onClick={() => onUpdateFilters({ needsDev: data.workspaceFilters.needsDevOnly ? null : 1 })}
                  className="group inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs text-[#4B4B4B]"
                >
                  {data.workspaceFilters.needsDevOnly ? (
                    <img src="/icons/radio-checked.png" alt="" width={14} height={14} className="h-3.5 w-3.5" />
                  ) : (
                    <>
                      <img src="/icons/radio-default.png" alt="" width={14} height={14} className="h-3.5 w-3.5 group-hover:hidden" />
                      <img src="/icons/radio-hover.png" alt="" width={14} height={14} className="hidden h-3.5 w-3.5 group-hover:block" />
                    </>
                  )}
                  仅看需开发
                </button>
              </div>
            ) : isTaskHome ? (
              <div className="mt-2 flex items-center gap-2">
                <WorkspaceFilterSelect
                  width={96}
                  plain
                  searchable
                  searchPlaceholder="搜索项目"
                  value={activeProjectId}
                  onChange={(value) => onUpdateFilters({ projectId: value || null })}
                  options={projectFilterOptions}
                />
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={needsDevOnly}
                  onClick={() => setNeedsDevOnly((current) => !current)}
                  className="group inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs text-[#4B4B4B]"
                >
                  {needsDevOnly ? (
                    <img src="/icons/radio-checked.png" alt="" width={14} height={14} className="h-3.5 w-3.5" />
                  ) : (
                    <>
                      <img src="/icons/radio-default.png" alt="" width={14} height={14} className="h-3.5 w-3.5 group-hover:hidden" />
                      <img src="/icons/radio-hover.png" alt="" width={14} height={14} className="hidden h-3.5 w-3.5 group-hover:block" />
                    </>
                  )}
                  仅看需开发
                </button>
              </div>
            ) : isValueHome ? (
              <div className="mt-2 flex gap-2">
                <WorkspaceFilterSelect
                  width={96}
                  plain
                  searchable
                  searchPlaceholder="搜索项目"
                  value={activeProjectId}
                  onChange={(value) => onUpdateFilters({ projectId: value || null })}
                  options={projectFilterOptions}
                />
                <WorkspaceFilterSelect
                  width={96}
                  plain
                  placeholderMuted
                  value={valueJudgementFilter}
                  onChange={setValueJudgementFilter}
                  options={valueJudgementFilterOptions}
                />
              </div>
            ) : null}
            {isTaskHome ? (
              canCreateTask ? (
                <button
                  type="button"
                  onClick={() => onCreateTask(activeProjectId || undefined)}
                  className="mt-6 flex h-10 w-full shrink-0 items-center justify-between rounded-lg border border-[#D9D9D9] bg-white px-2.5 shadow-[0px_2px_4px_0px_rgba(48,105,249,0.04)] hover:bg-[#FAFAFA]"
                >
                  <span className="inline-flex items-center gap-2">
                    <img src="/icons/add-project.png" alt="" width={16} height={16} className="h-4 w-4" />
                    <span className="text-sm text-[rgba(0,0,0,0.85)]">新建需求</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <kbd className="flex h-5 w-5 items-center justify-center rounded bg-[#F5F6F7] text-[11px] text-black/25">⌘</kbd>
                    <kbd className="flex h-5 w-5 items-center justify-center rounded bg-[#F5F6F7] text-[11px] text-black/25">K</kbd>
                  </span>
                </button>
              ) : null
            ) : isValueHome ? null : canCreateProject ? (
              <button
                type="button"
                onClick={() => onCreateProject("NOT_STARTED")}
                className={`${isProjectHome ? "mt-6" : "mt-8"} flex h-10 w-full shrink-0 items-center justify-between rounded-lg border border-[#D9D9D9] bg-white px-2.5 shadow-[0px_2px_4px_0px_rgba(48,105,249,0.04)] hover:bg-[#FAFAFA]`}
              >
                <span className="inline-flex items-center gap-2">
                  <img src="/icons/add-project.png" alt="" width={16} height={16} className="h-4 w-4" />
                  <span className="text-sm text-[rgba(0,0,0,0.85)]">新建项目</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <kbd className="flex h-5 w-5 items-center justify-center rounded bg-[#F5F6F7] text-[11px] text-black/25">⌘</kbd>
                  <kbd className="flex h-5 w-5 items-center justify-center rounded bg-[#F5F6F7] text-[11px] text-black/25">K</kbd>
                </span>
              </button>
            ) : null}
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden px-4 pb-4 pt-0">
            {isProjectHome ? (
              projectStatusFilters.map((item) => {
                const active = item.key === "all" ? activeStatuses.length === 0 : activeStatuses.includes(item.key as Exclude<WorkspaceStatus, "all">);
                const count = projectStatusCounts[item.key];
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-tip={item.key === "all" ? "点击「全部」，取消选中其他状态" : "点击 选中/反选，shift + 点击 多选"}
                    onClick={(event) => {
                      const nextStatuses = item.key === "all" ? [] : event.shiftKey ? toggleFilterKey(activeStatuses, item.key) : plainStatusSelection(activeStatuses, item.key);
                      setActiveStatusesState(nextStatuses);
                      onUpdateStatusFilters(nextStatuses);
                    }}
                    className={`status-pill-tip flex h-[46px] w-full items-center rounded-xl border px-3 text-left text-sm transition focus:outline-none ${
                      active
                        ? "border-[#0655FE] bg-white font-medium text-[#3069F9] shadow-[0px_6px_16px_0px_rgba(47,107,255,0.12)]"
                        : "border-[#E5E6EB] bg-white font-normal text-[#181818] hover:border-[#3069F9]"
                    }`}
                  >
                    {item.label}（{count}）
                  </button>
                );
              })
            ) : isTaskHome ? (
              taskStatusFilters.map((item) => {
                const active = item.key === "all" ? taskStatusFilter.length === 0 : taskStatusFilter.includes(item.key);
                const count = taskCounts[item.key];
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-tip={item.key === "all" ? "点击「全部」，取消选中其他状态" : "点击 选中/反选，shift + 点击 多选"}
                    onClick={(event) => setTaskStatusFilter(item.key === "all" ? [] : event.shiftKey ? toggleFilterKey(taskStatusFilter, item.key) : plainStatusSelection(taskStatusFilter, item.key))}
                    className={`status-pill-tip flex h-[46px] w-full items-center rounded-xl border px-3 text-left text-sm transition focus:outline-none ${
                      active
                        ? "border-[#0655FE] bg-white font-medium text-[#3069F9] shadow-[0px_6px_16px_0px_rgba(47,107,255,0.12)]"
                        : "border-[#E5E6EB] bg-white font-normal text-[#181818] hover:border-[#3069F9]"
                    }`}
                  >
                    {item.label}（{count}）
                  </button>
                );
              })
            ) : isValueHome ? (
              valueStatusFilters.map((item) => {
                const active = item.key === "all" ? valueStatusFilter.length === 0 : valueStatusFilter.includes(item.key);
                const count = valueCounts[item.key];
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-tip={item.key === "all" ? "点击「全部」，取消选中其他状态" : "点击 选中/反选，shift + 点击 多选"}
                    onClick={(event) => setValueStatusFilter(item.key === "all" ? [] : event.shiftKey ? toggleFilterKey(valueStatusFilter, item.key) : plainStatusSelection(valueStatusFilter, item.key))}
                    className={`status-pill-tip flex h-[46px] w-full items-center rounded-xl border px-3 text-left text-sm transition focus:outline-none ${
                      active
                        ? "border-[#0655FE] bg-white font-medium text-[#3069F9] shadow-[0px_6px_16px_0px_rgba(47,107,255,0.12)]"
                        : "border-[#E5E6EB] bg-white font-normal text-[#181818] hover:border-[#3069F9]"
                    }`}
                  >
                    {item.label}（{count}）
                  </button>
                );
              })
            ) : (
              data.goalNavigationItems.map((goal) => (
                <GoalNavCard
                  key={goal.id}
                  goal={goal}
                  active={expandedGoalId === goal.id}
                  onSelect={() => {
                    setExpandedGoalId(goal.id);
                    onUpdateFilters({ goalId: goal.isAll ? null : goal.id });
                  }}
                />
              ))
            )}
          </div>
        </aside>

        <section className="flex min-w-0 flex-col overflow-hidden">
          {isTaskHome ? (
            visibleTasks.length ? (
              activeView === "card" ? (
                <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
                  <div className="py-4">
                    <TaskMasonryGrid
                      tasks={visibleTasks}
                      canEdit={canManageProductTask}
                      canManageTask={(task) => canManageProductTask && workAllowsEdit(task.status, data.permissions.canEditTerminalProjectWork)}
                      onEditTask={onEditTask}
                      onDeleteTask={onDeleteTask}
                      onViewTask={onViewTaskDetail}
                    />
                  </div>
                </div>
              ) : (
                <TaskListTable
                  tasks={visibleTasks}
                  canManage={canManageProductTask}
                  canEditTerminalProjectWork={data.permissions.canEditTerminalProjectWork}
                  onViewDetail={onViewTaskDetail}
                  onEdit={onEditTask}
                  onDelete={onDeleteTask}
                />
              )
            ) : (
              <div className={`${bleedCardList ? "my-4" : ""} flex h-full min-h-0 flex-col rounded-2xl bg-white`}>
                <EmptyProjectSection
                  title="暂无需求"
                  description="调整筛选条件，或新建需求开始规划。"
                  buttonLabel="新建需求"
                  canCreate={canCreateTask}
                  onCreate={() => onCreateTask(activeProjectId || undefined)}
                />
              </div>
            )
          ) : isValueHome ? (
            visibleValueProjects.length ? (
              activeView === "card" ? (
                <div className="min-h-0 flex-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
                  <div className="flex h-full w-max items-stretch gap-4">
                    {visibleValueProjects.map((project) => (
                      <ValueHomeCard
                        key={project.id}
                        project={project}
                        canCreateValueTrack={canCreateValueTrack}
                        canManageProjectAndValueTracking={canManageProjectAndValueTracking}
                        onCreateValueTrack={() => onCreateValueTrack(project.id)}
                        onEditValueTrack={onEditValueTrack}
                        onEditValueOverview={() => onEditValueOverview(project)}
                        onViewDetail={() => onViewValueDetail(project)}
                        onViewTrack={onViewTrack}
                      />
                    ))}
                  </div>
                </div>
              ) : (
                <ValueListTable
                  projects={visibleValueProjects}
                  canManage={canManageProjectAndValueTracking}
                  canCreateTrack={canCreateValueTrack}
                  onViewDetail={onViewValueDetail}
                  onEdit={onEditValueOverview}
                  onCreateTrack={(project) => onCreateValueTrack(project.id)}
                  onEditTrack={onEditValueTrack}
                />
              )
            ) : (
              <div className="flex h-full min-h-0 flex-col rounded-2xl bg-white">
                <EmptyProjectSection
                  title="暂无价值跟踪"
                  description="调整筛选条件，或等项目上线后进入价值跟踪。"
                  buttonLabel="填报价值跟踪"
                  canCreate={canCreateValueTrack && Boolean(activeProjectId)}
                  onCreate={() => onCreateValueTrack(activeProjectId || undefined)}
                />
              </div>
            )
          ) : data.projectWorkspaceItems.length ? (
            activeView === "card" ? (
              <div className="min-h-0 flex-1 overflow-x-auto overflow-y-hidden">
                <div className="flex h-full w-max items-stretch gap-4">
                {data.projectWorkspaceItems.map((project) => (
                  <ProjectCard
                    key={project.id}
                    project={project}
                    canCreateTask={canCreateTask && projectAllowsNewRequirement(project.status)}
                    canCreateValueTrack={canCreateValueTrack}
                    canManageProjectAndValueTracking={canManageProjectAndValueTracking}
                    canManageProductTask={canManageProductTask}
                    canEditTerminalProjectWork={data.permissions.canEditTerminalProjectWork}
                    onCreateTask={() => onCreateTask(project.id)}
                    onCreateValueTrack={() => onCreateValueTrack(project.id)}
                    onBackfill={
                      canBackfillProjectRequirement && project.needsDevelopment === true && project.status === "COMPLETED"
                        ? () => onBackfill(project)
                        : undefined
                    }
                    onViewDetail={() => onViewProjectDetail(project)}
                    onEditProject={() => onEditProject(project)}
                    onDeleteProject={() => onDeleteProject(project)}
                    onEditTask={onEditTask}
                    onDeleteTask={onDeleteTask}
                    onEditValueTrack={onEditValueTrack}
                    onEditValueOverview={() => onEditValueOverview(project)}
                    onViewTaskDetail={onViewTaskDetail}
                    onViewTrack={onViewTrack}
                  />
                ))}
                </div>
              </div>
            ) : (
              <div className="min-h-0 flex-1">
              <ProjectTreeTable
                projects={data.projectWorkspaceItems}
                expandedProjectId={normalizedExpandedProjectId}
                activePanel={activeProjectPanel}
                canCreateTask={canCreateTask}
                canCreateValueTrack={canCreateValueTrack}
                canManageProjectAndValueTracking={canManageProjectAndValueTracking}
                canManageProductTask={canManageProductTask}
                canBackfill={canBackfillProjectRequirement}
                canEditTerminalProjectWork={data.permissions.canEditTerminalProjectWork}
                onToggleExpand={(projectId) => setExpandedProjectId((current) => current === projectId ? null : projectId)}
                onSwitchPanel={(panel) => onUpdateFilters({ projectPanel: panel === "task" ? null : panel })}
                onCreateTask={onCreateTask}
                onCreateValueTrack={onCreateValueTrack}
                onBackfill={onBackfill}
                onViewDetail={onViewProjectDetail}
                onEditProject={onEditProject}
                onDeleteProject={onDeleteProject}
                onEditTask={onEditTask}
                onDeleteTask={onDeleteTask}
                onViewTask={onViewTaskDetail}
                onEditValueTrack={onEditValueTrack}
              />
              </div>
            )
          ) : (
            <div className="flex h-full min-h-0 flex-col rounded-2xl bg-white">
              <EmptyProjectSection
                title="暂无项目"
                description="调整筛选条件，或新建项目开始规划。"
                buttonLabel="新建项目"
                canCreate={canCreateProject}
                onCreate={() => onCreateProject("NOT_STARTED")}
              />
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export function QuarterlyWorkContent({ data }: Props) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [tab, setTab] = useState<BoardTab>("board");
  const [viewMode, setViewMode] = useState<ViewMode>("card");
  const [needsDevOnly, setNeedsDevOnly] = useState(false);
  const [departmentTab, setDepartmentTab] = useState<DepartmentTab>(data.defaultDepartmentOrgNodeId ?? data.departments[0]?.id ?? "");
  const [teamTab, setTeamTab] = useState<TeamTab>("all");
  const [createDialog, setCreateDialog] = useState<CreateDialogState>(null);
  const [editDialog, setEditDialog] = useState<EditDialogState>(null);
  const [backfillDialog, setBackfillDialog] = useState<{ project: ProjectWorkspaceItem } | null>(null);
  const [projectDialog, setProjectDialog] = useState<ProjectDialogState>(null);
  // 详情抽屉只存 id、从 data 实时派生：编辑弹窗保存后页面数据刷新，抽屉内容随之更新，且抽屉不被关闭
  const [projectDetailDialogId, setProjectDetailDialogId] = useState<string | null>(null);
  const [taskDetailDialogId, setTaskDetailDialogId] = useState<string | null>(null);
  const [valueDetailDialogId, setValueDetailDialogId] = useState<string | null>(null);
  const projectDetailDialog = projectDetailDialogId
    ? data.projectWorkspaceItems.find((row) => row.id === projectDetailDialogId) ?? null
    : null;
  const taskDetailDialog = taskDetailDialogId
    ? data.taskWorkspaceItems.find((row) => row.id === taskDetailDialogId)
        ?? data.projectWorkspaceItems.flatMap((row) => row.tasks).find((task) => task.id === taskDetailDialogId)
        ?? null
    : null;
  const valueDetailDialog = valueDetailDialogId
    ? data.valueWorkspaceItems.find((row) => row.id === valueDetailDialogId)
        ?? data.projectWorkspaceItems.find((row) => row.id === valueDetailDialogId)
        ?? null
    : null;
  const [createValueTrackDialog, setCreateValueTrackDialog] = useState(false);
  const [createValueTrackProjectId, setCreateValueTrackProjectId] = useState<string | null>(null);
  const [valueTrackDialog, setValueTrackDialog] = useState<ValueTrackDialogState>(null);
  const [valueOverviewDialog, setValueOverviewDialog] = useState<ValueOverviewDialogState>(null);
  const [tabSearchInput, setTabSearchInput] = useState("");
  const [tabSearchQuery, setTabSearchQuery] = useState("");
  const legacyLinkNormalizedRef = useRef(false);
  const valueTrackLogSectionRef = useRef<HTMLDivElement | null>(null);
  const [valueTrackDeleteDialog, setValueTrackDeleteDialog] = useState<ValueTrackDeleteState>(null);
  const [projectDeleteDialog, setProjectDeleteDialog] = useState<ProjectDeleteState>(null);
  const [boardDeleteDialog, setBoardDeleteDialog] = useState<BoardDeleteState>(null);
  const [createProjectDialog, setCreateProjectDialog] = useState<ProjectStatus | null>(null);
  const [createProjectProductGoalIds, setCreateProjectProductGoalIds] = useState<string[]>([]);
  const [operationLogDialog, setOperationLogDialog] = useState<{ targetId?: string; targetTitle: string } | null>(null);
  const canManageProjectAndValueTracking = data.permissions.canManageProjectAndValueTracking;
  const canManageProductTask = data.permissions.canManageProductTask;
  const canCreateProject = data.canCreate && canManageProjectAndValueTracking;
  const canCreateTask = data.canCreate && canManageProductTask;
  const canCreateValueTrack = data.canCreate && canManageProjectAndValueTracking;
  const teamDepartmentMap = useMemo(
    () => new Map(data.teamOptions.map((team) => [team.id, team.departmentOrgNodeId])),
    [data.teamOptions]
  );
  const filteredTeamOptions = useMemo(
    () => data.teamOptions.filter((team) => team.departmentOrgNodeId === departmentTab),
    [data.teamOptions, departmentTab]
  );
  const teamTabs = useMemo(
    () => departmentTab ? [{ id: "all" as const, name: "全部" }, ...filteredTeamOptions] : [],
    [filteredTeamOptions, departmentTab]
  );
  const belongsToSelectedDepartment = useMemo(
    () => (teamOrgNodeId: string | null, departmentOrgNodeId: string | null) => {
      if (departmentOrgNodeId) {
        return departmentOrgNodeId === departmentTab;
      }
      return Boolean(teamOrgNodeId && teamDepartmentMap.get(teamOrgNodeId) === departmentTab);
    },
    [departmentTab, teamDepartmentMap]
  );
  const handleFormSuccess = (ownerTeamOrgNodeId: Props["data"]["memberOptions"][number]["teamOrgNodeId"] | null) => {
    if (teamTab !== "all" && ownerTeamOrgNodeId !== teamTab) {
      setTeamTab("all");
    }
  };
  // 处于详情地址时继续筛选/切换 tab：回到普通列表地址（抽屉由 pathname 驱动自动关闭）
  const detailPanel = pathname.startsWith("/quarterly-work/requirement/")
    ? "task"
    : pathname.startsWith("/quarterly-work/project/")
      ? "project"
      : pathname.startsWith("/quarterly-work/value/")
        ? "value"
        : null;
  const pushWorkspaceUrl = (params: URLSearchParams) => {
    const base = detailPanel ? "/quarterly-work" : pathname;
    if (detailPanel && !params.has("panel")) params.set("panel", detailPanel);
    const nextQuery = params.toString();
    router.push(nextQuery ? `${base}?${nextQuery}` : base);
  };
  const updatePeriodFilters = (nextYear: number, nextQuarter: string | number) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("year", String(nextYear));
    params.set("quarter", String(nextQuarter));
    pushWorkspaceUrl(params);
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
  /** 项目状态多选：写多个 status 参数；空数组表示全部 */
  const updateStatusFilters = (nextStatuses: readonly string[]) => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("status");
    for (const status of nextStatuses) {
      params.append("status", status);
    }
    pushWorkspaceUrl(params);
  };
  /** 打开「编辑项目价值」弹窗：优先用列表已组装的总览项，否则按项目摘要现组（供列表与详情抽屉共用） */
  const openValueOverviewDialog = (item: ProjectWorkspaceItem) => {
    const overview = data.valueOverviewItems.find((row) => row.id === item.id);
    if (overview) {
      setValueOverviewDialog(overview);
      return;
    }
    setValueOverviewDialog({
      id: item.id,
      title: item.title,
      ownerId: item.ownerId,
      owner: item.owner,
      departmentOrgNodeId: item.departmentOrgNodeId,
      teamOrgNodeId: item.teamOrgNodeId,
      workloadPersonDay: item.valueTrackSummary.totalWorkloadPersonDay ?? item.workloadPersonDay,
      otherCost: item.otherCost,
      expectedOutcome: item.expectedOutcome,
      actualValue: item.actualValue,
      valueJudgement: item.valueJudgement,
      valueTrackStatus: item.valueTrackStatus,
      status: item.status,
      launchedAt: item.launchedAt,
      firstVersionWorkloadPersonDay: item.valueTrackSummary.firstVersionWorkloadPersonDay,
      postLaunchIterationWorkloadPersonDay: item.valueTrackSummary.postLaunchIterationWorkloadPersonDay,
      firstVersionCompletionPercent: item.valueTrackSummary.firstVersionCompletionPercent,
      completionIsFinal: item.valueTrackSummary.completionIsFinal,
      includedRequirementCount: item.valueTrackSummary.includedRequirementCount,
      missingWorkloadRequirementCount: item.valueTrackSummary.missingWorkloadRequirementCount,
      valueTrackOverdue: item.valueTrackSummary.overdue,
      currentTrackingSequence: item.valueTrackSummary.currentSequence,
    });
  };
  const visibleColumns = useMemo(
    () => data.columns.map((column) => ({
      ...column,
      items: column.items.filter((item: Props["data"]["columns"][number]["items"][number]) => {
        if (!belongsToSelectedDepartment(item.teamOrgNodeId, item.departmentOrgNodeId)) return false;
        return teamTab === "all" ? true : item.teamOrgNodeId === teamTab;
      }),
    })),
    [data.columns, belongsToSelectedDepartment, teamTab]
  );
  const visibleProjectColumns = useMemo(
    () => data.projectColumns.map((column) => ({
      ...column,
      items: column.items.filter((item: Props["data"]["projectColumns"][number]["items"][number]) => {
        if (!belongsToSelectedDepartment(item.teamOrgNodeId, item.departmentOrgNodeId)) return false;
        return teamTab === "all" ? true : item.teamOrgNodeId === teamTab;
      }),
    })),
    [data.projectColumns, belongsToSelectedDepartment, teamTab]
  );
  const visibleProductGoalColumns = useMemo(
    () => data.productGoalColumns.map((column) => ({
      ...column,
      items: column.items.filter((item: Props["data"]["productGoalColumns"][number]["items"][number]) => {
        if (!belongsToSelectedDepartment(item.teamOrgNodeId, item.departmentOrgNodeId)) return false;
        return teamTab === "all" ? true : item.teamOrgNodeId === teamTab;
      }),
    })),
    [data.productGoalColumns, belongsToSelectedDepartment, teamTab]
  );
  const visibleValueOverviewItems = useMemo(
    () => data.valueOverviewItems.filter((item) =>
      matchesDepartmentAndTeamScope(item, departmentTab, teamTab, teamDepartmentMap),
    ),
    [data.valueOverviewItems, departmentTab, teamTab, teamDepartmentMap]
  );
  const visibleValueTrackItems = useMemo(
    () => data.valueTrackItems.filter((item) =>
      matchesDepartmentAndTeamScope(item, departmentTab, teamTab, teamDepartmentMap),
    ),
    [data.valueTrackItems, departmentTab, teamTab, teamDepartmentMap]
  );
  const filteredProductGoalColumns = useMemo(
    () => visibleProductGoalColumns.map((column) => ({
      ...column,
      items: column.items.filter((item) => matchesFuzzySearch(item.title, tabSearchQuery)),
    })),
    [visibleProductGoalColumns, tabSearchQuery],
  );
  const filteredProjectColumns = useMemo(
    () => visibleProjectColumns.map((column) => ({
      ...column,
      items: column.items.filter((item) => matchesFuzzySearch(item.title, tabSearchQuery)),
    })),
    [visibleProjectColumns, tabSearchQuery],
  );
  const filteredTaskColumns = useMemo(
    () => visibleColumns.map((column) => ({
      ...column,
      items: column.items.filter((item) =>
        matchesFuzzySearch(item.title, tabSearchQuery) && (!needsDevOnly || item.needsDevelopment === true)
      ),
    })),
    [visibleColumns, tabSearchQuery, needsDevOnly],
  );
  const filteredValueOverviewItems = useMemo(
    () => visibleValueOverviewItems.filter((item) => matchesFuzzySearch(item.title, tabSearchQuery)),
    [visibleValueOverviewItems, tabSearchQuery],
  );
  const filteredValueTrackItems = useMemo(() => {
    const items = visibleValueTrackItems.filter((item) =>
      matchesFuzzySearch(item.projectTitle, tabSearchQuery),
    );
    return [...items].sort((left, right) => new Date(right.trackedAt).getTime() - new Date(left.trackedAt).getTime());
  }, [visibleValueTrackItems, tabSearchQuery]);
  const filteredOperationLogs = useMemo(
    () => data.operationLogs.filter((log) => {
      if (!matchesDepartmentAndTeamScope(log, departmentTab, teamTab, teamDepartmentMap)) return false;
      return matchesFuzzySearch(`${log.targetTitle} ${log.remark ?? ""} ${log.operator}`, tabSearchQuery);
    }),
    [data.operationLogs, departmentTab, teamTab, teamDepartmentMap, tabSearchQuery],
  );
  const applyTabSearch = () => {
    setTabSearchQuery(tabSearchInput.trim());
  };
  const clearTabSearch = () => {
    setTabSearchInput("");
    setTabSearchQuery("");
  };
  // 「新增价值跟踪」：为项目新增一条跟踪快照记录（填报预生成检查任务走各任务的填报入口）
  const openValueTrackCreateDialog = (projectId?: string | null) => {
    setCreateValueTrackProjectId(projectId ?? null);
    setCreateValueTrackDialog(true);
  };
  const focusValueTrackLogs = (projectTitle: string) => {
    setTabSearchInput(projectTitle);
    setTabSearchQuery(projectTitle.trim());
    window.requestAnimationFrame(() => {
      valueTrackLogSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };
  // 详情抽屉与地址栏同步：语义化链接可分享，关闭抽屉回列表无需刷新（本版 Next 与 window.history 集成，pathname 同步、不刷新页面）
  const pushDetailUrl = (url: string) => {
    window.history.pushState({ depotDetail: true }, "", url);
  };
  const openProjectDetail = (id: string) => {
    setProjectDetailDialogId(id);
    pushDetailUrl(`/quarterly-work/project/${id}`);
  };
  const openTaskDetail = (id: string) => {
    setTaskDetailDialogId(id);
    pushDetailUrl(`/quarterly-work/requirement/${id}`);
  };
  const openValueDetail = (id: string) => {
    setValueDetailDialogId(id);
    pushDetailUrl(`/quarterly-work/value/${id}`);
  };
  // pushState 打开的抽屉（带 depotDetail 标记）→ 回退到列表地址；直接链接进入 → 替换回列表地址
  const closeDetailDialog = (close: () => void) => {
    if (window.history.state?.depotDetail) {
      window.history.back();
      return;
    }
    window.history.replaceState(null, "", "/quarterly-work");
    close();
  };
  // 旧通知链接（?panel=task&workId=X / ?panel=project|value&projectId=Y）挂载时规范化为语义化详情链接
  useEffect(() => {
    if (legacyLinkNormalizedRef.current) return;
    legacyLinkNormalizedRef.current = true;
    if (pathname !== "/quarterly-work") return;
    const { workId, detailProjectId, panel } = data.workspaceFilters;
    if (workId) {
      window.history.replaceState(null, "", `/quarterly-work/requirement/${workId}`);
      return;
    }
    if (detailProjectId && panel === "project") {
      window.history.replaceState(null, "", `/quarterly-work/project/${detailProjectId}`);
      return;
    }
    if (detailProjectId && panel === "value") {
      window.history.replaceState(null, "", `/quarterly-work/value/${detailProjectId}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // pathname 驱动抽屉开关：直接访问/回退/前进都由地址栏决定抽屉状态
  useEffect(() => {
    const match = pathname.match(/^\/quarterly-work\/(requirement|project|value)\/([^/]+)$/);
    if (!match) {
      setTaskDetailDialogId(null);
      setProjectDetailDialogId(null);
      setValueDetailDialogId(null);
      return;
    }
    const kind = match[1];
    const id = decodeURIComponent(match[2]);
    if (kind === "requirement") {
      // 需求抽屉可叠加在项目抽屉上（项目抽屉内点需求卡片），保留项目抽屉状态
      setTaskDetailDialogId(id);
      setValueDetailDialogId(null);
      return;
    }
    if (kind === "project") {
      setTaskDetailDialogId(null);
      setProjectDetailDialogId(id);
      setValueDetailDialogId(null);
      return;
    }
    setTaskDetailDialogId(null);
    setProjectDetailDialogId(null);
    setValueDetailDialogId(id);
  }, [pathname]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setTabSearchInput("");
      setTabSearchQuery("");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [departmentTab, teamTab, tab]);
  const visibleProductGoalOptions = useMemo(
    () => visibleProductGoalColumns.flatMap((column) => column.items).map((item) => ({
      id: item.id,
      title: item.title,
      year: item.year,
    })),
    [visibleProductGoalColumns]
  );
  const getProductGoalOptionsForForm = (currentProductGoalIds?: string[]) => {
    const missingIds = (currentProductGoalIds ?? []).filter(
      (goalId) => !visibleProductGoalOptions.some((goal) => goal.id === goalId),
    );
    if (!missingIds.length) return visibleProductGoalOptions;
    const extraGoals = missingIds
      .map((goalId) => data.productGoalOptions.find((goal) => goal.id === goalId))
      .filter((goal): goal is NonNullable<typeof goal> => Boolean(goal));
    return [...visibleProductGoalOptions, ...extraGoals];
  };
  const getMemberOptionsForForm = (preserveOwnerId?: string | null) =>
    resolveMemberOptionsForForm(data.memberOptions, departmentTab, teamDepartmentMap, preserveOwnerId);
  const tabSearchBarProps = {
    inputValue: tabSearchInput,
    onInputChange: setTabSearchInput,
    appliedQuery: tabSearchQuery,
    onSearch: applyTabSearch,
    onClear: clearTabSearch,
  };
  return (
    <>
        <QuarterlyWorkShell
          data={data}
          canCreateProject={canCreateProject}
          canCreateTask={canCreateTask}
          canCreateValueTrack={canCreateValueTrack}
          canManageProjectAndValueTracking={canManageProjectAndValueTracking}
          canManageProductTask={canManageProductTask}
          canBackfillProjectRequirement={data.permissions.canBackfillProjectRequirement}
          onUpdateFilters={updateWorkspaceFilters}
          onUpdateStatusFilters={updateStatusFilters}
          onReleaseDetail={detailPanel ? (nextTab) => {
            const params = new URLSearchParams(searchParams.toString());
            params.set("panel", nextTab);
            if (nextTab === "task" || nextTab === "value") params.delete("status");
            pushWorkspaceUrl(params);
          } : undefined}
          onCreateProject={(status) => setCreateProjectDialog(status)}
          onCreateTask={(projectId) => setCreateDialog({ status: "NOT_STARTED", title: "未启动", projectId })}
          onViewProjectDetail={(item) => openProjectDetail(item.id)}
          onViewTaskDetail={(item) => openTaskDetail(item.id)}
          onViewValueDetail={(item) => openValueDetail(item.id)}
          onCreateValueTrack={(projectId) => {
            setCreateValueTrackProjectId(projectId ?? null);
            setCreateValueTrackDialog(true);
          }}
          onBackfill={(project) => setBackfillDialog({ project })}
          onEditProject={(item) => setProjectDialog({ item, title: projectTitleByStatus[item.status] })}
          onDeleteProject={(item) => setProjectDeleteDialog(item)}
          onEditTask={(item) => setEditDialog({ item, title: columnTitleByStatus[item.status] })}
          onDeleteTask={(item) => setBoardDeleteDialog(item)}
          onEditValueTrack={(item) => setValueTrackDialog({
            track: item,
            project: data.projectWorkspaceItems.find((row) => row.id === item.projectId) ?? null,
          })}
          onViewTrack={(item) => setValueTrackDialog({
            track: item,
            project: data.projectWorkspaceItems.find((row) => row.id === item.projectId) ?? null,
          })}
          onEditValueOverview={openValueOverviewDialog}
          onOpenOperationLogs={() => setOperationLogDialog({ targetTitle: "全部操作日志" })}
        />

      <Dialog open={!!createDialog} onClose={() => setCreateDialog(null)} title="新增需求" stickyLayout>
        {createDialog && (
          <QuarterlyWorkForm
            data={data}
            mode="create"
            status={createDialog.status}
            defaultProjectId={createDialog.projectId}
            departmentOrgNodeId={departmentTab}
            memberOptions={getMemberOptionsForForm()}
            onClose={() => setCreateDialog(null)}
            onSuccess={handleFormSuccess}
            stickyLayout
          />
        )}
      </Dialog>

      <Dialog open={!!editDialog} onClose={() => setEditDialog(null)} title="编辑需求" stickyLayout>
        {editDialog && (
          <QuarterlyWorkForm
            data={data}
            mode="edit"
            status={editDialog.item.status}
            item={editDialog.item}
            departmentOrgNodeId={departmentTab}
            memberOptions={getMemberOptionsForForm(editDialog.item.ownerId)}
            onClose={() => setEditDialog(null)}
            onSuccess={handleFormSuccess}
            stickyLayout
          />
        )}
      </Dialog>

      <Dialog open={!!backfillDialog} onClose={() => setBackfillDialog(null)} title="补录需求" stickyLayout>
        {backfillDialog && (
          <QuarterlyWorkForm
            data={data}
            mode="backfill"
            status="COMPLETED"
            fixedProject={backfillDialog.project}
            departmentOrgNodeId={departmentTab}
            memberOptions={getMemberOptionsForForm(backfillDialog.project.ownerId)}
            onClose={() => setBackfillDialog(null)}
            onSuccess={handleFormSuccess}
            stickyLayout
          />
        )}
      </Dialog>

      <Dialog open={!!projectDialog} onClose={() => setProjectDialog(null)} title="编辑项目" stickyLayout>
        {projectDialog && (
          <ProjectEditForm
            data={data}
            item={projectDialog.item}
            productGoalOptions={getProductGoalOptionsForForm(projectDialog.item.productGoalIds)}
            departmentOrgNodeId={departmentTab}
            memberOptions={getMemberOptionsForForm(projectDialog.item.ownerId)}
            onClose={() => setProjectDialog(null)}
          />
        )}
      </Dialog>

      {projectDetailDialog ? (
        <ProjectDetailDrawer
          project={projectDetailDialog}
          canEditProject={
            canManageProjectAndValueTracking
            && (projectAllowsNewRequirement(projectDetailDialog.status)
              || projectAllowsEditTerminal(projectDetailDialog.status, data.permissions.canEditTerminalProjectWork))
          }
          canCreateTask={canCreateTask && projectAllowsNewRequirement(projectDetailDialog.status)}
          canEditTerminalProjectWork={data.permissions.canEditTerminalProjectWork}
          canManageValueTracking={canManageProjectAndValueTracking}
          onClose={() => closeDetailDialog(() => setProjectDetailDialogId(null))}
          onEditProject={() => {
            const item = projectDetailDialog;
            setProjectDialog({ item, title: projectTitleByStatus[item.status] });
          }}
          onCreateTask={() => {
            setCreateDialog({ status: "NOT_STARTED", title: "未启动", projectId: projectDetailDialog.id });
          }}
          onEditTask={(task) => {
            setEditDialog({ item: task, title: columnTitleByStatus[task.status] });
          }}
          onEditValueOverview={() => {
            openValueOverviewDialog(projectDetailDialog);
          }}
          onEditValueTrack={(track) => {
            setValueTrackDialog({
              track,
              project: data.projectWorkspaceItems.find((row) => row.id === track.projectId) ?? null,
            });
          }}
          onViewTask={(task) => openTaskDetail(task.id)}
        />
      ) : null}

      {taskDetailDialog ? (
        <RequirementDetailDrawer
          task={taskDetailDialog}
          canEdit={canManageProductTask && workAllowsEdit(taskDetailDialog.status, data.permissions.canEditTerminalProjectWork)}
          onClose={() => closeDetailDialog(() => setTaskDetailDialogId(null))}
          onEdit={() => {
            const item = taskDetailDialog;
            setEditDialog({ item, title: columnTitleByStatus[item.status] });
          }}
        />
      ) : null}

      {valueDetailDialog ? (
        <ValueTrackDetailDrawer
          project={valueDetailDialog}
          canManageValueTracking={canManageProjectAndValueTracking}
          onClose={() => closeDetailDialog(() => setValueDetailDialogId(null))}
          onEditValueOverview={() => {
            openValueOverviewDialog(valueDetailDialog);
          }}
          onEditValueTrack={(track) => {
            setValueTrackDialog({
              track,
              project: data.projectWorkspaceItems.find((row) => row.id === track.projectId) ?? null,
            });
          }}
        />
      ) : null}

      {operationLogDialog ? (
        <OperationLogDialog
          logs={operationLogDialog.targetId
            ? data.operationLogs.filter((log) => log.targetId === operationLogDialog.targetId)
            : data.operationLogs}
          targetTitle={operationLogDialog.targetTitle}
          onClose={() => setOperationLogDialog(null)}
        />
      ) : null}

      <Dialog open={!!valueOverviewDialog} onClose={() => setValueOverviewDialog(null)} title="编辑项目价值" stickyLayout>
        {valueOverviewDialog ? (
          <ValueOverviewEditForm
            item={valueOverviewDialog}
            onClose={() => setValueOverviewDialog(null)}
          />
        ) : null}
      </Dialog>

      <Dialog open={createValueTrackDialog} onClose={() => {
        setCreateValueTrackDialog(false);
        setCreateValueTrackProjectId(null);
      }} title="新增价值跟踪" stickyLayout>
        {createValueTrackDialog ? (
          <ValueTrackCreateForm
            data={data}
            defaultProjectId={createValueTrackProjectId ?? undefined}
            onClose={() => {
              setCreateValueTrackDialog(false);
              setCreateValueTrackProjectId(null);
            }}
          />
        ) : null}
      </Dialog>

      <Dialog open={!!valueTrackDialog} onClose={() => setValueTrackDialog(null)} title="编辑价值跟踪" stickyLayout>
        {valueTrackDialog ? (
          <ValueTrackSubmitForm
            track={valueTrackDialog.track}
            project={valueTrackDialog.project}
            onClose={() => setValueTrackDialog(null)}
          />
        ) : null}
      </Dialog>

      <Dialog open={!!valueTrackDeleteDialog} onClose={() => setValueTrackDeleteDialog(null)} title="删除价值跟踪">
        {valueTrackDeleteDialog ? (
          <ValueTrackDeleteForm
            item={valueTrackDeleteDialog}
            onClose={() => setValueTrackDeleteDialog(null)}
          />
        ) : null}
      </Dialog>

      <Dialog open={!!projectDeleteDialog} onClose={() => setProjectDeleteDialog(null)} title="删除项目">
        {projectDeleteDialog ? (
          <ProjectDeleteForm
            item={projectDeleteDialog}
            onClose={() => setProjectDeleteDialog(null)}
          />
        ) : null}
      </Dialog>

      <Dialog open={!!boardDeleteDialog} onClose={() => setBoardDeleteDialog(null)} title="删除需求">
        {boardDeleteDialog ? (
          <QuarterlyWorkDeleteForm
            item={boardDeleteDialog}
            onClose={() => setBoardDeleteDialog(null)}
          />
        ) : null}
      </Dialog>

      <Dialog open={!!createProjectDialog} onClose={() => {
        setCreateProjectDialog(null);
        setCreateProjectProductGoalIds([]);
      }} title="新增项目" stickyLayout>
        {createProjectDialog && (
          <ProjectCreateForm
            data={data}
            productGoalOptions={visibleProductGoalOptions}
            departmentOrgNodeId={departmentTab}
            memberOptions={getMemberOptionsForForm()}
            defaultStatus={createProjectDialog}
            defaultProductGoalIds={createProjectProductGoalIds}
            onClose={() => {
              setCreateProjectDialog(null);
              setCreateProjectProductGoalIds([]);
            }}
          />
        )}
      </Dialog>
    </>
  );
}
