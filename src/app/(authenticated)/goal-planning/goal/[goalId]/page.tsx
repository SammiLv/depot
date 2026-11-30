import GoalPlanningPage from "../../page";

export default async function GoalDetailPage({
  searchParams,
}: {
  params: Promise<{ goalId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // goalId 由客户端 content 按 pathname 解析并打开对应编辑抽屉，这里只需渲染同一张列表页（背景停在目标 tab）
  const query = await searchParams;
  return GoalPlanningPage({ searchParams: Promise.resolve({ ...query, panel: "goal" }) });
}
