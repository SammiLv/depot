# P0＋P1 SQLite 操作说明

本工具只读源库，在新文件中进行转换，不原地删表、不清空已有目标、不自动切换应用数据库。支持下述两份经过审核的 92 表 SQLite 源基线，目标均为 P1 的 87 表结构；记录数、ID 和空表状态不固定。MySQL、Docker 和后续批次不在本工具范围。

需要项目已安装的 Node、pnpm、Prisma，以及 Python 3.9+（仅标准库）。从项目根目录执行。现网必须先停应用、调度器及所有其他写入，再取一致性快照；不能仅复制存在 WAL 的主 `.db` 文件。以下命令是未来经授权后的操作方法，本次交付不表示已在现网执行。

## 文件与职责

| 文件 | 职责 |
| --- | --- |
| `p1.py` | 一致性快照、只读预检、归档准备、空目标转换与逐表校验 |
| `source-v1.json` | 无业务数据的版本化 DDL、索引、列、迁移文件校验值，以及全部 92 张表的去向 |
| `source-production-v1.json` | 现网独立源基线，继承本地基线并明确覆盖 11 张已审核的表定义；不包含业务记录，不改写迁移校验基线 |
| `references-v1.json` | P1 改造前的全仓模型／delegate 引用定位；JSON、SQL 和多态对象另行语义检查 |
| `p1-migrations/20261201100000_p1_retire_legacy_models/migration.sql` | 收缩迁移，保留已应用历史，使用 Prisma `migrate deploy` 执行 |
| `permission-snapshot.ts` | 在隔离副本调用真实权限解析器及年度指标、考核页面查询，用于前后比较 |
| `test_p1.py` | 合成数据下的数据库及应用集成测试 |
| `test_production_p1.py` | 合成现网结构下的转换、基线隔离及缺失物理外键的逻辑关联保护测试 |

收缩迁移刻意放在默认 `db/prisma/migrations/` 之外。普通部署仅发布兼容代码，不会自动删表。执行转换时，工具把未修改的历史迁移及本批收缩迁移组合为独立迁移集，并由 Prisma 记录真实执行历史，不伪造已应用记录。不能将该收缩 SQL 直接塞进普通更新包提前执行。

## 选择现网源基线

默认仍为 `--baseline local-v1`，沿用原本地基线。2026-12-01 收到的现网副本应在 `preflight`、`prepare`、`import`、`validate` 各步骤显式使用 `--baseline production-v1`。不自动识别、不修改原 `source-v1.json`，未知结构仍阻断。

现网基线记录了真实 DDL：部分列顺序／引号、布尔默认值 `false`、旧 `Project.productGoalId` 列，以及 `PersonalKpi`、`PersonalKpiActionLog`、`KpiRatingAdjustmentLog` 缺少的三项外键声明。本批只退役原定五张旧表及周期 `ruleId`，保留以上已有差异和旧列的全部值，不自动补外键或清理该列。额外检查这三项逻辑关联，发现孤儿（含必填关联为空字符串）即停止；不能用物理外键不存在来规避关联检查。

因此，生产基线的 `ready: true` 表示本批归档、数据与结构保留验证通过，不表示目标与 Prisma schema 零差异。目标的 `preservedSchemaDifferences` 明确列出上述四张表；若要求消除这些既有差异，须另行实施校准及回归，不能直接执行 `migrate diff` 生成的删列／重建 SQL。原本地基线的零差异验收要求不变。

现网尚有 `20260920150000_add_kpi_score_direction` 的旧 checksum：本次已与 Git 提交 `00a9efd` 中迁移文件的 UTF-8/CRLF 字节精确匹配；该文件与当前版本只改了回填说明注释，执行 SQL 相同。它仍默认阻断，按下面既有 `--review` 机制审核；不能直接覆盖基线里的迁移校验值。每个新快照须重新绑定审核文件。

Windows 现网预检示例（路径改为当次冻结快照和新报告路径；不要省略基线参数）：

```powershell
py -3 -B scripts/db-simplification/p1.py preflight --baseline production-v1 --source "C:\appdeploy\depot\db\backups\NEW-RUN\source.db" --output "C:\appdeploy\depot\db\backups\NEW-RUN\preflight.json"
```

如仅剩已审核的旧 checksum，生成绑定本次指纹的 `review.json` 后，使用新的报告路径重跑上述命令并加 `--review "C:\appdeploy\depot\db\backups\NEW-RUN\review.json"`；后续 `prepare`／`import` 同样携带基线和审核参数。`validate` 携带同一基线及对应归档。

2026-12-01 现网副本本地演练：收到主库及 WAL 后，先复制到受控目录，再以 SQLite backup API 合并已提交 WAL，源为 92 表、6,965 条业务记录。经上述 checksum 审核后预检通过；隔离目标为 87 表、6,939 条保留记录，旧五表 26 条全部归档。保留数据逐行、DDL／索引／外键定义及原始 103 条迁移历史验证通过，目标仅新增一条真实 P1 执行记录；完整性、物理与补充逻辑关联检查通过。恢复副本逻辑数据与源相同，冻结源及用户提供的三个文件未改动。

35 项数据库测试通过，现网副本转换前后 84 组用户／角色及组织组合的实际权限、年度目标与各有数据年份的考核页面服务查询完全一致。未做浏览器人工验收，也未执行现网切换。输入文件在现网的原始复制是否同一停写时刻不可由本地文件证明；正式操作须重新停写并取一致性快照，重做预检与指纹审核。详细数据、归档、`review.json`、校验来源证据及 `acceptance-summary.json` 均在已忽略的 `db/backups/prod-p1-20261201/`，不提交业务数据。

## 第一阶段：兼容代码与归档准备

当前应用 schema 已移除五个旧模型和周期 `ruleId`，创建周期不再写旧字段。它可读取保留旧结构的 92 表库，也可读取清理后的 87 表库。运行时、seed、脚本和表单不再使用旧模型。旧表和旧字段存在时，保留原数据；新建周期的旧字段仍由旧库的空值默认行为保持为空。

示例（源库路径须替换；输出目录每次使用新路径）：

```sh
P1_SOURCE="/absolute/path/to/stopped-source.db"
P1_RUN="$PWD/db/backups/p1-$(date +%Y%m%d-%H%M%S)"

pnpm db:simplify:p1 snapshot --source "$P1_SOURCE" \
  --target "$P1_RUN/source.db" --output "$P1_RUN/snapshot.json"

pnpm db:simplify:p1 preflight --source "$P1_RUN/source.db" \
  --output "$P1_RUN/preflight.json"

# 只有预检通过后才继续。prepare 只准备快照和归档，不清理任何表。
pnpm db:simplify:p1 prepare --source "$P1_RUN/source.db" \
  --output "$P1_RUN/prepare"
```

快照通过 SQLite backup API 包含已提交 WAL 数据，并在冻结前转换为 DELETE 日志模式；记录 SHA-256 后只读保存。预检核对结构、索引、历史迁移、外键、受影响的逻辑关联、规则快照及旧权限代码，输出每张表的数量和后续去向。

### 异常处理

预检失败即停止，不跳过记录，也不直接清空旧引用。

P1 基线、审核文件和归档 JSON 显式使用 UTF-8，避免 Windows 默认 cp936 导致中文默认值误判或归档乱码。历史迁移只在内容经版本化基线 SHA-256 验证后，识别 LF／CRLF 两种换行校验值；独立迁移集使用与基线哈希一致的文件内容，不更改源库历史记录。SQL 内容有变化时仍须审核，不能用换行兼容代替差异调查。

本地演练通过不代表现网结构与本地基线相同，即使两边都是 92 张表。`unsupported_structure.details` 会列出缺少／新增／定义不同的列、期望与实际建表 SQL、缺少／新增的索引；`unsupported_migration_history` 会列出缺少／新增的迁移名。SQL 差异也可能只涉及引号、约束名称或列顺序，需结合列、外键与索引判断，不能仅凭表名断言数据损坏。报告仍按受控数据保存。

现网结构不匹配时，先用本次冻结快照生成详细预检报告，逐项核对字段、约束、索引和迁移来源；确认保留策略后再开发独立版本的现网基线及对应转换验证。在该快照副本上完成归档、转换、逐表数据对账和应用回归后，才能安排切换。不得直接用现网 DDL 覆盖 `source-v1.json`，也不得改写 `_prisma_migrations.checksum` 或关闭结构检查来获得 `ready: true`。

- 非空 `BusinessAssessmentCycle.ruleId`：当前没有经过业务确认的转换规则，因此停止，需另行补齐规则映射、快照验证和对应测试。SQL 也有同样的保护。
- 不认识的结构、触发器、视图、旧权限代码或受影响的孤儿引用：停止，先评估映射与依赖。
- 已有 `PersonalKpi → User` 缺失关联或历史迁移校验值差异：默认仍停止。技术人员只有确认本批不改变相关数据并记录处理依据后，才可提供针对该快照的 `--review` 文件；这不代表已修复历史缺陷。

例外文件格式如下；`finding` 必须完整复制自当次预检的相应条目，不能改写或增加可忽略错误类型：

```json
{
  "sourceDataSha256": "当次预检中的完整源数据指纹",
  "acceptedFindings": [
    {
      "finding": {"kind": "从当次预检复制的完整错误对象"},
      "reason": "确认其为本批不涉及的既有问题、保留方式及后续处置依据"
    }
  ]
}
```

例外仅支持上述不受本批改动的两类问题，不能放行结构冲突、旧规则引用或其他业务关联错误。指纹包含整个源库数据和迁移历史；本地例外不能用于不同的现网快照。源数据变化后须重新预检和评估。`preflight`、`prepare` 和 `import` 均可显式传入 `--review /absolute/path/to/review.json`，不存在全局跳过校验开关。

归档保存五张旧表全部列、原 ID、关联、时间、DDL、逐表数量及周期旧引用。年度指标现行 `OrgPermissionGrant` 原样保留，旧授权只归档，不覆盖新授权；新旧行数和直接锚点差异不能当作有效权限覆盖率，须配合运行时比较。

## 第二阶段：本批验收后清理旧结构

兼容代码在现网验收、观察结束后，重新停写并取得最新快照，重新预检、评估异常。不能以第一阶段的旧归档替代新数据。`import` 会再次制作一致性副本、归档并核验归档校验值，随后在全新目标文件上执行本批收缩迁移。

```sh
# 使用新的 P1_SOURCE 和新的 P1_RUN；目标文件必须尚不存在。
pnpm db:simplify:p1 import --source "$P1_SOURCE" \
  --target "$P1_RUN/p1.db" --output "$P1_RUN/convert"

pnpm db:simplify:p1 validate --source "$P1_RUN/convert/source.db" \
  --target "$P1_RUN/p1.db" --archive "$P1_RUN/convert/archive.json" \
  --output "$P1_RUN/final-validation.json"

DATABASE_URL="file:$P1_RUN/p1.db" pnpm exec prisma migrate diff \
  --from-config-datasource --to-schema db/prisma/schema.prisma \
  --exit-code --config db/prisma.config.ts
```

若需要已评估的例外，对 `import` 加当次 `--review`。出现非零退出码就停止，不切库。`ready: true` 表示本批对账通过；如果同时报告 `preservedExistingForeignKeyFindings` 非零，表示保留了已评估的旧缺陷，不能据此声称数据库已无孤儿。

转换校验覆盖：目标 87 表、全部保留表逐行数据、周期仅移除旧字段、索引与外键定义、原始审计及权限、五表完整归档、原迁移历史原样保留、本批真实迁移记录、完整性及外键异常未增加。失败后保留目标与报告，使用另一新路径重试，不自动清库。

确认所有报告、业务验收及恢复方案后，再由授权的部署操作将应用连接指向新目标；工具本身不改 `.env`、不停止服务、不启动通知，也不自动切换。SQLite 专用连接层不变。

## 回退与数据保密

- 兼容阶段：旧结构保留，P1 不迁移现行权限或更改考核快照；恢复旧代码前仍须停写并检查新旧数据兼容性，不能仅凭旧表存在作判断。
- 目标库尚未开放正式写入：可停止新应用，切回保留的原库与配套旧代码。
- 已开放新写入：先停写，保存新库，完成新数据对账与回填后再决定切回；不能直接恢复旧快照丢弃新增数据。
- 删除旧字段后，旧代码会查询 `ruleId`，不能单独回滚代码而继续使用 87 表库。
- 原数据库、归档、员工数据及详细报告只允许放在仓库外受控目录或已忽略的 `db/backups/`。工具创建的 JSON、归档和数据库采用受限权限，不修改 `.gitignore`。只将脱敏的汇总报告提交代码库。

## 本地验收命令

```sh
pnpm run test:db-simplification
pnpm run test:permissions:all
pnpm run test:talent
pnpm run test:kpi
pnpm run test:quarterly-work
pnpm exec tsc --noEmit
pnpm run lint
```

权限集成入口始终创建独立空测试库，不使用调用者的数据库。迁移测试另在 92 表兼容库与 87 表清理库验证真实权限／页面查询和权限矩阵写入。生产构建可在隔离库上运行 `NOTIFICATION_SCHEDULER_ENABLED=false DATABASE_URL=file:/absolute/path/to/test-copy.db pnpm exec next build --webpack`，避免沙箱内 Turbopack 的端口绑定限制。构建可能运行 bootstrap，因此也必须用测试副本。

2026-12-01 的本地验收汇总见项目 `requirements/数据库表结构精简P0-P1验收报告.md`。现网最新快照、浏览器业务验收、观察期和正式切换尚未执行。
