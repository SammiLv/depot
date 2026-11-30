/**
 * 一次性运维脚本：手动触发系统 bootstrap（菜单/权限种子同步）。
 * 正常在登录链路自动执行；菜单结构变更后未重新登录时可手动跑一次。
 * 用法：node --import tsx scripts/sync-system-bootstrap-once.ts
 */
import { ensureInitialSystemBootstrap } from "@/server/bootstrap/system-bootstrap";
import { prisma } from "@/server/db/prisma";

async function main() {
  await ensureInitialSystemBootstrap();
  const menus = await prisma.menuPermission.findMany({
    orderBy: { sortOrder: "asc" },
    select: { code: true, name: true, path: true, sortOrder: true },
  });
  console.table(menus);
}

void main();
