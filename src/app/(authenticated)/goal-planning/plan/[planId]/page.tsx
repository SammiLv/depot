import GoalPlanningPage from "../../page";

export default async function PlanDetailPage({
  searchParams,
}: {
  params: Promise<{ planId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // planId 由客户端 content 按 pathname 解析并打开对应详情抽屉，这里只需渲染同一张列表页
  const query = await searchParams;
  return GoalPlanningPage({ searchParams: Promise.resolve({ ...query, panel: "plan" }) });
}
