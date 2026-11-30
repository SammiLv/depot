import { requireCurrentUser } from "@/server/auth/current-user";
import { getQuarterlyWorkData } from "@/server/quarterly-work/quarterly-work-query";
import { GoalPlanningContent } from "./content";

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

export default async function GoalPlanningPage({ searchParams }: PageProps) {
  const currentUser = await requireCurrentUser();
  const params = searchParams ? await searchParams : undefined;
  const selectedQuarterRaw = readParam(params?.quarter);
  const viewRaw = readParam(params?.view);
  const data = await getQuarterlyWorkData(currentUser, {
    selectedYear: parseIntParam(params?.year),
    selectedQuarter: selectedQuarterRaw === "all" ? "all" : parseIntParam(params?.quarter),
    // card 也要显式透传：否则服务端回退角色默认（管理员/主管默认列表），导致切换卡片不生效
    view: viewRaw === "list" ? "list" : viewRaw === "card" ? "card" : undefined,
    // 目标规划页两个 tab：规划（plan，默认）/ 目标（goal）
    panel: readParam(params?.panel) === "goal" ? "goal" : "plan",
    orgNodeId: readParam(params?.orgNodeId) ?? null,
    teamId: readParam(params?.teamId) ?? null,
    ownerId: readParam(params?.ownerId) ?? null,
    query: readParam(params?.q) ?? null,
  });
  return <GoalPlanningContent data={data} />;
}
