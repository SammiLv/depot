import { redirect } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getQuarterlyWorkData } from "@/server/quarterly-work/quarterly-work-query";
import { QuarterlyWorkContent } from "./content";

type PageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

function readParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function parseIntParam(value: string | string[] | undefined) {
  const raw = readParam(value);
  if (!raw) return undefined;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : undefined;
}

const workspaceStatuses = ["all", "DELAYED", "NOT_STARTED", "IN_PROGRESS", "LAUNCHED", "COMPLETED", "CLOSED"] as const;

function parseStatusesParam(value: string | string[] | undefined) {
  const raw = Array.isArray(value) ? value : value ? [value] : [];
  return raw.filter((item): item is (typeof workspaceStatuses)[number] =>
    (workspaceStatuses as readonly string[]).includes(item),
  );
}

function parsePanelParam(value: string | string[] | undefined) {
  const raw = readParam(value);
  if (raw === "goal" || raw === "project" || raw === "task" || raw === "value") {
    return raw;
  }
  return undefined;
}

export default async function QuarterlyWorkPage({ searchParams }: PageProps) {
  const currentUser = await requireCurrentUser();
  const params = searchParams ? await searchParams : undefined;
  const panelRaw = readParam(params?.panel);
  const panelParam = parsePanelParam(params?.panel);
  // 目标 tab 已独立为「目标规划」一级菜单：旧链接 panel=goal 重定向过去（其余参数保留）
  if (panelParam === "goal" || panelRaw === "plan") {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(params ?? {})) {
      if (key === "panel" || value === undefined) continue;
      const raw = readParam(value);
      if (raw) next.set(key, raw);
    }
    if (panelRaw === "plan") next.set("panel", "plan");
    const query = next.toString();
    redirect(query ? `/goal-planning?${query}` : "/goal-planning");
  }
  const selectedYear = readParam(params?.year) === "all" ? "all" : parseIntParam(params?.year);
  const selectedQuarterRaw = readParam(params?.quarter);
  const selectedQuarter = selectedQuarterRaw === "all" ? "all" : parseIntParam(params?.quarter);
  const viewRaw = readParam(params?.view);
  const projectPanelRaw = readParam(params?.projectPanel);
  const workIdRaw = readParam(params?.workId);
  const projectIdRaw = readParam(params?.projectId);
  // 旧通知链接的 panel+projectId 组合是详情定位而非列表过滤；projectId 单独出现仍是项目过滤器
  const legacyDetailProjectId =
    projectIdRaw && (panelParam === "project" || panelParam === "value") ? projectIdRaw : undefined;
  const data = await getQuarterlyWorkData(currentUser, {
    selectedYear,
    selectedQuarter,
    goalId: readParam(params?.goalId) ?? undefined,
    // card 也要显式透传：否则服务端回退角色默认（管理员/主管默认列表），导致切换卡片不生效
    view: viewRaw === "list" ? "list" : viewRaw === "card" ? "card" : undefined,
    projectPanel: projectPanelRaw === "value" ? "value" : undefined,
    panel: panelParam,
    status: parseStatusesParam(params?.status),
    orgNodeId: readParam(params?.orgNodeId) ?? null,
    teamId: readParam(params?.teamId) ?? null,
    ownerId: readParam(params?.ownerId) ?? null,
    projectId: legacyDetailProjectId ? null : (projectIdRaw ?? null),
    workId: readParam(params?.detailWorkId) ?? workIdRaw ?? null,
    detailProjectId: readParam(params?.detailProjectId) ?? legacyDetailProjectId ?? null,
    query: readParam(params?.q) ?? null,
    needsDevOnly: readParam(params?.needsDev) === "1",
  });
  return <QuarterlyWorkContent data={data} />;
}
