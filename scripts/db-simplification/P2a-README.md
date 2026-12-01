# P2a 盘点模板配置内嵌：操作与恢复

P2a 独立于 P2b。保留 SQLite 及现有连接层，只将 `TalentRatingOption`、`TalentGradeThreshold`、`TalentNineBoxRule` 三类配置内嵌到 `TalentReviewTemplateVersion`。维度、维度评分、人工校准和冻结结果不迁移、不重算。

## 发布边界

- P1 正在由用户单独部署。部署 P1 时使用已审阅的 P1 提交（本分支基点 `c36cc15`），不能顺带部署 P2a 的未验收改动。
- P2a 第一阶段扩展、回填并切换应用：物理表数保持原有 87 或 92，新增三列 JSON 配置、`configFormatVersion=1`、`configRevision`。默认迁移目录仅包含扩展迁移，不含本批删表迁移。
- 新应用从 JSON 读取；旧三表存在时，配置写入、复制和删除在同一事务同步旧表，保留旧 ID、顺序及时间。旧表全不存在时正常运行；部分缺失则停止写入。
- 仍需停写切换。P1 旧进程只写旧表，不能与 P2a 新进程并行写入；否则产生配置漂移，后续预检会阻止收缩。
- 第二阶段在业务验收及观察期后重新取最新快照，单独归档和收缩：P1 已清理为 87 表时得到 84 表；P1 仅兼容发布、仍为 92 表时得到 89 表。本工具不顺带清理 P1 的五张表。
- 三表收缩 SQL 在 `p2a-migrations/`，不要复制进默认迁移目录。P2a 不能在未扩展数据库上直接启动。后续 P1 收缩若以已经扩展的库为源，需要对应版本的转换工具；原 P1 工具会拒绝未知结构。

## 运行前提

从项目根目录执行；需要已安装的 Node、pnpm、Prisma 和 Python 3.9+（标准库）。命令必须以明确的真实库路径运行，不依赖 `.env` 默认库。工具只读源库、创建新目标，不自动切库、修改连接配置或覆盖已有文件。

停应用、调度器和所有写入方后，以 SQLite backup API 获取一致性快照。源库可与本地数量不同；DDL、索引、迁移历史及关联必须通过逐项核验。未知结构或配置孤儿均停止，不跳过、不补造记录。

```sh
P2A_SOURCE="/absolute/path/to/stopped-current.db"
P2A_RUN="$PWD/db/backups/p2a-$(date +%Y%m%d-%H%M%S)"

# snapshot 子命令只负责一致性备份，可用于本批源库。
pnpm db:simplify:p1 snapshot --source "$P2A_SOURCE" \
  --target "$P2A_RUN/source.db" --output "$P2A_RUN/snapshot.json"

pnpm db:simplify:p2a preflight --source "$P2A_RUN/source.db" \
  --output "$P2A_RUN/preflight.json"
```

预检默认拦截所有错误。仅已有 KPI/User 缺失关联与历史迁移校验值差异，可按 [P1 异常处理](README.md#异常处理) 逐项确认原因，再为当次快照提供 `--review /absolute/path/to/review.json`。本地例外不能复用到现网；结构差异和配置漂移不能放行。

## 第一阶段：扩展、回填、兼容发布

```sh
# prepare 与 P1 同名命令不同：它在新目标执行扩展和完整回填，保留三张旧表。
pnpm db:simplify:p2a prepare --source "$P2A_RUN/source.db" \
  --target "$P2A_RUN/expanded.db" --output "$P2A_RUN/prepare"

pnpm db:simplify:p2a validate --expanded-only \
  --source "$P2A_RUN/prepare/source.db" --target "$P2A_RUN/expanded.db" \
  --archive "$P2A_RUN/prepare/archive.json" --output "$P2A_RUN/expanded-validation.json"
```

需评估例外时仅在 `prepare` 加当次 `--review`。只有命令成功且报告 `ready: true`，才能将 P2a 配套代码连接到新库，执行配置、复制发布、评分、校准、确认与角色验收。安装依赖并生成 Prisma Client，使用隔离副本构建，通知和调度保持关闭；正式启用通知遵循原部署流程。工具已执行真实 Prisma `migrate deploy`，不需要手工标记迁移已执行。

也可以通过默认迁移部署扩展，但必须先完成最新快照演练及同样的验证；不能让 P1 老进程在回填后继续写旧配置。本批不使用 `db push`、演示 seed 或改写历史迁移。

## 第二阶段：独立清理三张旧表

观察完成后重新停写，用最新正在使用的扩展库作为 `P2A_SOURCE`，并使用新的 `P2A_RUN`。不能用首次发布前的快照替代最新业务数据。

```sh
pnpm db:simplify:p2a import --source "$P2A_SOURCE" \
  --target "$P2A_RUN/p2a.db" --output "$P2A_RUN/contract"

pnpm db:simplify:p2a validate \
  --source "$P2A_RUN/contract/source.db" --target "$P2A_RUN/p2a.db" \
  --archive "$P2A_RUN/contract/archive.json" --output "$P2A_RUN/final-validation.json"
```

需要例外时在 `import` 提供针对最新源数据的 `--review`。工具核对新旧配置完全一致，再在新目标执行删表；已有 JSON 不会被旧表重新覆盖。`prepare`/`import` 均支持未扩展源，另验证了原 92 表直达 89 表路径；正式发布仍按扩展、观察、收缩两阶段执行。

所有保留表逐行比较；模板仅允许增加预期配置字段；三类配置全部版本逐项对账；检查 DDL、索引、完整性、外键异常未增加、旧迁移历史及新增真实迁移回执。每次保存源快照、三表完整归档、源模板、归档 SHA-256、预检和验证报告。

P1 已收缩的 84 表目标还应执行：

```sh
DATABASE_URL="file:$P2A_RUN/p2a.db" pnpm exec prisma migrate diff \
  --from-config-datasource --to-schema db/prisma/schema.prisma \
  --exit-code --config db/prisma.config.ts
```

保留 P1 五表的 89 表兼容目标会存在预期的 P1 结构差异，不应为追求此命令零差异直接删表。目标验收通过后，由部署人员在停写窗口切换连接并复核；命令不会替代人工切换。

## 回退与保密

- 兼容阶段：先停写并预检确认 JSON 与旧表一致，再回退到配套 P1 代码；按 P1 当时的 87/92 表状态选版本。旧表存在本身不代表可回退。
- 收缩后不能仅回滚旧代码。尚未开放新写入，可回到收缩前的配套库；已开放新写入，先保全新库并做增量对账／回填，不能恢复旧快照丢数据。
- 原始快照、归档和详细报告放仓库外受控目录或已忽略的 `db/backups/`；包含人员及盘点明细，不提交版本库。工具限制文件权限，不修改 `.gitignore`。

本地结果见 [P2a 验收报告](../../requirements/数据库表结构精简P2a验收报告.md)。本地通过不代表现网验收、观察或切换已完成。
