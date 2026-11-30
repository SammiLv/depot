"use client";

/**
 * 季度工作（项目需求）与目标规划共用的通用组件与工具。
 * 从 quarterly-work/content.tsx 抽出，避免两个菜单互相 import 页面内容文件。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Select as RjSelect } from "@rjmart/ui";
import { ChevronDown, Search, X } from "lucide-react";
import type { getQuarterlyWorkData } from "@/server/quarterly-work/quarterly-work-query";

export type QuarterlyWorkData = Awaited<ReturnType<typeof getQuarterlyWorkData>>;
export type ProjectStatus = QuarterlyWorkData["projectColumns"][number]["status"];

export const projectTitleByStatus: Record<ProjectStatus, string> = {
  NOT_STARTED: "未启动",
  IN_PROGRESS: "进行中",
  LAUNCHED: "已上线",
  COMPLETED: "已完成",
  CLOSED: "关闭",
};

export const projectStatusTagClass: Record<ProjectStatus, string> = {
  NOT_STARTED: "bg-[#F5F5F5] text-[#181818]",
  IN_PROGRESS: "bg-[#E8F2FF] text-[#3069F9]",
  LAUNCHED: "bg-[#E8FFEA] text-[#00B42A]",
  COMPLETED: "bg-[#E8FFEA] text-[#00B42A]",
  CLOSED: "bg-[#FFECE8] text-[#F53F3F]",
};

export function toggleFilterKey<T>(list: readonly T[], key: T): T[] {
  return list.includes(key) ? list.filter((item) => item !== key) : [...list, key];
}

/**
 * 状态 pill 普通点击语义：
 * - 多选时点【已选中】的项：反选移除它，保留未点击的其他状态；
 * - 其他情况：单选替换为点击项（已单选它则取消回到全部）。
 * 追加多选只能 Shift+点击（toggleFilterKey）。
 */
export function plainStatusSelection<T>(current: readonly T[], key: T): T[] {
  if (current.length >= 2 && current.includes(key)) {
    return current.filter((item) => item !== key);
  }
  return current.length === 1 && current[0] === key ? [] : [key];
}

export function valueJudgementLabel(value: string | null | undefined) {
  if (!value?.trim()) return "-";
  if (value === "超出预期") return "超预期";
  return value;
}

export type MemberOption = QuarterlyWorkData["memberOptions"][number];
export type MemberPickerOption = MemberOption & { label: string };

export function memberBelongsToDepartment(
  member: MemberOption,
  departmentTab: string,
  teamDepartmentMap: Map<string, string>,
) {
  if (member.departmentOrgNodeId) {
    return member.departmentOrgNodeId === departmentTab;
  }
  return Boolean(member.teamOrgNodeId && teamDepartmentMap.get(member.teamOrgNodeId) === departmentTab);
}

export function buildMemberPickerOptions(members: MemberOption[]): MemberPickerOption[] {
  return members.map((member) => ({
    ...member,
    label: member.teamName ? `${member.name} · ${member.teamName}` : member.name,
  }));
}

export function resolveMemberOptionsForForm(
  allMembers: MemberOption[],
  departmentTab: string,
  teamDepartmentMap: Map<string, string>,
  currentOwnerId?: string | null,
) {
  // 新建/编辑的负责人候选只含在职人员；当前负责人即使是离职人员也保留显示（下方逻辑兜底）
  const filtered = allMembers.filter((member) =>
    !member.isResigned && memberBelongsToDepartment(member, departmentTab, teamDepartmentMap));
  if (currentOwnerId && !filtered.some((member) => member.id === currentOwnerId)) {
    const current = allMembers.find((member) => member.id === currentOwnerId);
    if (current) {
      return buildMemberPickerOptions([...filtered, current]);
    }
  }
  return buildMemberPickerOptions(filtered);
}

export function resolveDefaultOwnerId(memberOptions: MemberPickerOption[], ...preferredOwnerIds: Array<string | null | undefined>) {
  for (const preferredOwnerId of preferredOwnerIds) {
    if (preferredOwnerId && memberOptions.some((member) => member.id === preferredOwnerId)) {
      return preferredOwnerId;
    }
  }
  return memberOptions[0]?.id ?? "";
}

export function Dialog({
  open,
  onClose,
  title,
  children,
  stickyLayout = false,
  size = "lg",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  stickyLayout?: boolean;
  /** sm=紧凑确认框；lg=表单等大内容（默认） */
  size?: "sm" | "lg";
}) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div
        className={`relative w-full ${size === "sm" ? "max-w-md" : "max-w-2xl"} rounded-2xl border border-border bg-card shadow-xl ${
          stickyLayout
            ? "grid h-[min(90vh,max-content)] max-h-[90vh] grid-rows-[auto_minmax(0,1fr)] overflow-hidden"
            : "max-h-[90vh] overflow-y-auto"
        }`}
      >
        <div
          className={`flex shrink-0 items-center justify-between ${
            stickyLayout
              ? "px-6 py-4"
              : size === "sm"
                ? "sticky top-0 z-10 rounded-t-2xl bg-card px-5 pt-5 pb-2"
                : "sticky top-0 z-10 rounded-t-2xl bg-card px-6 pt-6 pb-5"
          }`}
        >
          <h2 className={size === "sm" ? "text-base font-semibold" : "text-lg font-semibold"}>{title}</h2>
          <button onClick={onClose} className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-muted">
            <X className="h-4 w-4" />
          </button>
        </div>
        {stickyLayout ? (
          <div className="min-h-0 overflow-hidden pl-6 pr-2 pb-6 pt-4">{children}</div>
        ) : (
          <div className={size === "sm" ? "" : "px-6 pb-6"}>{children}</div>
        )}
      </div>
    </div>
  );
}

export function matchesFuzzySearch(text: string, query: string) {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return true;
  return text.toLowerCase().includes(normalizedQuery);
}

export type OperationLogItem = QuarterlyWorkData["operationLogs"][number];

export function OperationLogDialog({
  logs,
  targetTitle,
  onClose,
}: {
  logs: OperationLogItem[];
  targetTitle: string;
  onClose: () => void;
}) {
  return (
    <Dialog open onClose={onClose} title={`操作日志：${targetTitle}`}>
      {logs.length ? (
        <div className="overflow-hidden rounded-xl border border-border">
          <div className="grid grid-cols-[0.8fr_0.7fr_1fr_2fr] gap-3 border-b border-border bg-muted/30 px-4 py-2.5 text-xs text-muted-foreground">
            <div>操作人</div>
            <div>操作内容</div>
            <div>时间</div>
            <div>操作备注</div>
          </div>
          <div className="divide-y divide-border">
            {logs.map((log) => (
              <div key={log.id} className="grid grid-cols-[0.8fr_0.7fr_1fr_2fr] gap-3 px-4 py-3 text-sm">
                <div className="text-muted-foreground">{log.operator}</div>
                <div className="text-muted-foreground">{log.action}</div>
                <div className="text-muted-foreground">{formatDateTimeLabel(log.createdAt)}</div>
                <div className="whitespace-pre-wrap break-words text-foreground">{log.remark || "—"}</div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="py-10 text-center text-sm text-muted-foreground">暂无操作日志</div>
      )}
    </Dialog>
  );
}

export function formatDateTimeLabel(value: Date | string | null | undefined) {
  if (!value) return "-";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function renderRequiredLabel(label: string) {
  const trimmedLabel = label.trimEnd();
  if (!trimmedLabel.endsWith("*")) return label;
  return <>{trimmedLabel.slice(0, -1).trimEnd()} <span className="text-destructive">*</span></>;
}

export function FormRow({ label, children, align = "start", labelClassName }: { label: string; children: React.ReactNode; align?: "start" | "center"; labelClassName?: string }) {
  const alignmentClass = labelClassName ?? (align === "center" ? "self-center" : "pt-3");
  return (
    <div className="grid grid-cols-[140px_minmax(0,1fr)] gap-4">
      <label className={`text-sm font-medium ${alignmentClass}`}>{renderRequiredLabel(label)}</label>
      <div>{children}</div>
    </div>
  );
}

export const stickyDialogFormClassName = "grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto] overflow-hidden";

export function StickyFormScroll({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-0 overflow-y-auto pr-4 [scrollbar-gutter:stable]">
      <div className="space-y-4">{children}</div>
    </div>
  );
}

export function StickyFormFooter({ children }: { children: React.ReactNode }) {
  return (
    <div className="space-y-3 bg-card pr-4 pt-4">{children}</div>
  );
}

export function MemberPicker({
  name,
  options,
  defaultValue,
}: {
  name: string;
  options: Array<{ id: string; label: string }>;
  defaultValue: string;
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
        onChange={(next) => setSelectedId(String(next ?? ""))}
        placeholder="搜索成员"
        className="w-full"
      />
    </>
  );
}

export function EmptyProjectSection({
  title,
  description,
  buttonLabel,
  canCreate,
  onCreate,
}: {
  title: string;
  description: string;
  buttonLabel: string;
  canCreate: boolean;
  onCreate: () => void;
}) {
  return (
    <div className="flex min-h-[180px] flex-1 flex-col items-center justify-center gap-2">
      <img src="/icons/empty-no-statistics.png" alt="" width={80} height={80} className="h-20 w-20" />
      <div className="flex w-full flex-col items-center gap-1">
        <div className="text-base font-medium leading-[30px] text-[#181818]">{title}</div>
        <div className="text-center text-xs leading-[18px] text-[#777777]">{description}</div>
      </div>
      {canCreate ? (
        <button
          type="button"
          onClick={onCreate}
          className="h-8 rounded-md bg-[#0655FE] px-4 text-sm leading-[22px] text-white hover:opacity-90"
        >
          {buttonLabel}
        </button>
      ) : null}
    </div>
  );
}

export const URL_IN_TEXT = /https?:\/\/[^\s<>"']+/g;

export function subscribeWorkspaceCardColumns(onChange: () => void) {
  const xxlQuery = window.matchMedia("(min-width: 1440px)");
  const xlQuery = window.matchMedia("(min-width: 1280px)");
  const mdQuery = window.matchMedia("(min-width: 768px)");
  xxlQuery.addEventListener("change", onChange);
  xlQuery.addEventListener("change", onChange);
  mdQuery.addEventListener("change", onChange);
  return () => {
    xxlQuery.removeEventListener("change", onChange);
    xlQuery.removeEventListener("change", onChange);
    mdQuery.removeEventListener("change", onChange);
  };
}

export function getWorkspaceCardColumnCount() {
  if (window.matchMedia("(min-width: 1440px)").matches) return 4;
  if (window.matchMedia("(min-width: 1280px)").matches) return 3;
  if (window.matchMedia("(min-width: 768px)").matches) return 2;
  return 1;
}

export function useWorkspaceCardColumnCount() {
  return useSyncExternalStore(subscribeWorkspaceCardColumns, getWorkspaceCardColumnCount, () => 3);
}

export const CREATE_MENU_WIDTH = 164;
export const CREATE_MENU_VIEWPORT_MARGIN = 16;
export const FILTER_MENU_MAX_WIDTH = 380;
export const FILTER_MENU_ITEM_X_PADDING = 28;
export const dropdownPanelEnterClass = "dropdown-panel-enter";
export const dropdownPanelEnterBodyClass = "dropdown-panel-enter-body";

export function measureFilterMenuWidth(labels: string[], minWidth: number) {
  const maxAllowed = Math.min(
    FILTER_MENU_MAX_WIDTH,
    typeof window === "undefined" ? FILTER_MENU_MAX_WIDTH : window.innerWidth - CREATE_MENU_VIEWPORT_MARGIN * 2,
  );
  if (typeof document === "undefined") {
    return Math.min(maxAllowed, Math.max(minWidth, CREATE_MENU_WIDTH));
  }
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) {
    return Math.min(maxAllowed, Math.max(minWidth, CREATE_MENU_WIDTH));
  }
  context.font = `14px ${getComputedStyle(document.body).fontFamily}`;
  let contentWidth = 0;
  for (const label of labels) {
    contentWidth = Math.max(contentWidth, context.measureText(label).width);
  }
  return Math.min(maxAllowed, Math.max(minWidth, Math.ceil(contentWidth + FILTER_MENU_ITEM_X_PADDING)));
}
export const CREATE_MENU_OFFSET_X = -16;
export const CREATE_MENU_OFFSET_Y = 4;


export function ListStatusTag({
  label,
  className,
}: {
  label: string;
  className: string;
}) {
  return (
    <span className={`inline-flex h-6 items-center whitespace-nowrap rounded px-2 text-xs leading-[18px] ${className}`}>
      {label}
    </span>
  );
}

export function WorkspaceFilterSelect({
  width,
  value,
  options,
  ariaLabel,
  disabled,
  placeholderMuted,
  searchable,
  searchPlaceholder,
  plain,
  onChange,
}: {
  width: 228 | 112 | 96;
  value: string;
  options: Array<{ value: string; label: string }>;
  ariaLabel?: string;
  disabled?: boolean;
  placeholderMuted?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  plain?: boolean;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number; width: number } | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const selectedOption = options.find((option) => option.value === value) ?? options[0] ?? null;
  const isPlaceholder = Boolean(placeholderMuted && !value);
  const filteredOptions = useMemo(() => {
    if (!searchable) return options;
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) return options;
    return options.filter((option) => option.label.toLowerCase().includes(normalizedQuery));
  }, [options, query, searchable]);

  useLayoutEffect(() => {
    if (!open) {
      setMenuPosition(null);
      setQuery("");
      return;
    }

    const updatePosition = () => {
      const anchor = wrapperRef.current;
      if (!anchor) return;

      const rect = anchor.getBoundingClientRect();
      const minWidth = Math.max(rect.width, searchable ? 228 : 0);
      const menuWidth = measureFilterMenuWidth(filteredOptions.map((option) => option.label), minWidth);
      const maxLeft = window.innerWidth - CREATE_MENU_VIEWPORT_MARGIN - menuWidth;
      const left = Math.max(CREATE_MENU_VIEWPORT_MARGIN, Math.min(rect.left, maxLeft));

      setMenuPosition({
        top: rect.bottom + CREATE_MENU_OFFSET_Y,
        left,
        width: menuWidth,
      });
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [filteredOptions, open, searchable]);

  useEffect(() => {
    if (!open || !searchable) return;
    searchInputRef.current?.focus();
  }, [open, searchable]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (wrapperRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [open]);

  const menu = !disabled && open && menuPosition ? (
    <div
      ref={menuRef}
      role="listbox"
      style={{ top: menuPosition.top, left: menuPosition.left, width: menuPosition.width }}
      className={`fixed z-50 ${dropdownPanelEnterClass}`}
    >
      <div
        className={`${dropdownPanelEnterBodyClass} flex flex-col rounded-lg bg-white p-1.5 shadow-[0_6px_16px_rgba(0,0,0,0.12)] ${
          searchable ? "max-h-80" : "max-h-64"
        }`}
      >
      {searchable ? (
        <div className="mb-0.5 flex h-8 shrink-0 items-center gap-2 rounded-md bg-[#F5F7F9] px-2">
          <Search className="h-3.5 w-3.5 shrink-0 text-[#777777]" />
          <input
            ref={searchInputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={searchPlaceholder ?? "搜索"}
            className="min-w-0 flex-1 bg-transparent text-sm leading-[22px] text-[#181818] outline-none placeholder:text-[#BDBDBD]"
          />
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
        {filteredOptions.length ? (
          filteredOptions.map((option) => {
            const active = option.value === value;
            return (
              <button
                key={option.value || "__empty"}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                }}
                className={`flex h-8 min-h-8 w-full shrink-0 items-center overflow-hidden rounded-md px-2 py-0 text-left text-sm leading-[22px] hover:bg-[#F5F5F5] ${
                  active ? "bg-[#F5F5F5] text-[#181818]" : "bg-transparent text-[#181818]"
                }`}
              >
                <span className="truncate">{option.label}</span>
              </button>
            );
          })
        ) : (
          <div className="flex h-8 shrink-0 items-center px-2 text-sm leading-[22px] text-[#777777]">未找到匹配项</div>
        )}
      </div>
      </div>
    </div>
  ) : null;

  return (
    <div
      ref={wrapperRef}
      className={`relative h-8 ${width === 228 ? "w-[228px]" : width === 96 ? "w-[96px]" : "w-[112px]"}`}
    >
      <button
        type="button"
        disabled={disabled}
        aria-label={ariaLabel ? `${ariaLabel}：${selectedOption?.label ?? ""}` : undefined}
        aria-expanded={!disabled && open}
        aria-haspopup="listbox"
        onClick={() => setOpen((current) => !current)}
        className={`flex h-8 w-full items-center rounded-md text-left text-sm outline-none disabled:cursor-not-allowed disabled:opacity-60 ${
          plain
            ? `bg-[#F5F7F9] px-2 pr-7 ${value ? "text-[#181818]" : "text-[#777777]"}`
            : `border border-[#F0F0F0] bg-[#FAFAFA] pl-3 pr-9 ${isPlaceholder ? "text-[#777777]" : "text-[#181818]"}`
        }`}
      >
        <span className="truncate">{selectedOption?.label ?? ""}</span>
      </button>
      <ChevronDown
        className={`pointer-events-none absolute top-1/2 h-4 w-4 -translate-y-1/2 text-[#4B4B4B] transition-transform duration-200 ${
          plain ? "right-2" : "right-3"
        } ${open ? "rotate-180" : ""}`}
      />
      {menu && typeof document !== "undefined" ? createPortal(menu, document.body) : null}
    </div>
  );
}


export const editableProjectStatuses: ProjectStatus[] = ["NOT_STARTED", "IN_PROGRESS", "LAUNCHED", "COMPLETED", "CLOSED"];

export const goalStickyNameShadow =
  "after:pointer-events-none after:absolute after:top-0 after:right-0 after:h-full after:w-8 after:translate-x-full after:content-[''] after:shadow-[inset_10px_0_8px_-8px_rgba(0,0,0,0.15)]";
export const goalStickyActionShadow =
  "before:pointer-events-none before:absolute before:top-0 before:left-0 before:h-full before:w-8 before:-translate-x-full before:content-[''] before:shadow-[inset_-10px_0_8px_-8px_rgba(0,0,0,0.15)]";
export const goalStickyNameClass =
  "sticky left-0 z-10 self-stretch overflow-visible bg-white pl-4 -my-3 py-3";
export const goalStickyActionClass =
  "sticky right-0 z-10 self-stretch overflow-visible bg-white pr-4 -my-3 py-3";

export function validateSelectedProductGoalIds(formData: FormData) {
  const productGoalIds = formData.getAll("productGoalIds").map((value) => String(value).trim()).filter(Boolean);
  if (!productGoalIds.length) {
    throw new Error("产品目标为必填项，请至少选择一个");
  }
}

export function ProductGoalMultiPicker({
  options,
  defaultSelectedIds = [],
}: {
  options: Array<{ id: string; title: string; year: number }>;
  defaultSelectedIds?: string[];
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>(defaultSelectedIds);

  return (
    <div className="space-y-2">
      {selectedIds.map((goalId) => (
        <input key={goalId} type="hidden" name="productGoalIds" value={goalId} />
      ))}
      <RjSelect
        multiple
        allowSearch
        options={options.map((goal) => ({ value: goal.id, label: `${goal.year} · ${goal.title}` }))}
        value={selectedIds}
        onChange={(v) => setSelectedIds(Array.isArray(v) ? v.map(String) : [])}
        placeholder="搜索产品目标"
        className="w-full"
      />
    </div>
  );
}

export function WorkspaceStatusTabs({
  value,
  onChange,
  items,
}: {
  value: string;
  onChange: (status: string) => void;
  items: ReadonlyArray<{ key: string; label: string }>;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const [activeKey, setActiveKey] = useState(value);
  const [slider, setSlider] = useState({ left: 0, width: 0 });
  const [enableTransition, setEnableTransition] = useState(false);

  useEffect(() => {
    setActiveKey(value);
  }, [value]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;

    const updateSlider = () => {
      const index = items.findIndex((tab) => tab.key === activeKey);
      const tab = list.querySelectorAll("button")[index];
      if (!(tab instanceof HTMLElement)) return;
      setSlider({ left: tab.offsetLeft, width: tab.offsetWidth });
    };

    updateSlider();
    const frame = window.requestAnimationFrame(() => setEnableTransition(true));
    const observer = new ResizeObserver(updateSlider);
    observer.observe(list);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [activeKey, items]);

  return (
    <div ref={listRef} className="relative flex h-full items-center gap-6">
      <span
        aria-hidden
        className={`pointer-events-none absolute bottom-0 h-0.5 bg-[#3069F9] ${
          enableTransition ? "transition-[left,width] duration-200 ease-in-out" : ""
        }`}
        style={{ left: slider.left, width: slider.width }}
      />
      {items.map((tabItem) => {
        const active = activeKey === tabItem.key;
        return (
          <button
            key={tabItem.key}
            type="button"
            onClick={() => {
              setActiveKey(tabItem.key);
              onChange(tabItem.key);
            }}
            className={`relative flex h-full items-center text-sm transition-colors duration-200 ${
              active ? "font-medium text-[#3069F9]" : "text-[#181818]"
            }`}
          >
            {tabItem.label}
          </button>
        );
      })}
    </div>
  );
}


/** 规划周期可选项：去年至明年各季度（格式 yyyy-Qn，与库 Select 搭配替代自建 QuarterSelect）。模块级常量，跨年刷新后自动更新 */
export function buildQuarterOptions(): Array<{ value: string; label: string }> {
  const year = new Date().getFullYear();
  return [year - 1, year, year + 1].flatMap((optionYear) =>
    [1, 2, 3, 4].map((quarter) => ({ value: `${optionYear}-Q${quarter}`, label: `${optionYear} Q${quarter}` })),
  );
}

export const quarterOptions = buildQuarterOptions();
