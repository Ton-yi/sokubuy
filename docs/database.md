# 数据库基线与服务契约

代码／契约实现 v0.1.26。既有托管功能含团队引导、活动工作区、成员协作、地图发布、私有草稿与 v2 需求导入；本轮增加团队地图资产和活动展厅配置，最终迁移与部署结果见交付状态。更新于 2026-11-10（日本时间）。

**v0.1.3 基线和团队引导已部署到独立 staging PostgreSQL 17.11.0.011。v0.1.5 的可空实际单价只修改本地基线、演练和规划契约，尚未向远端执行增量迁移。云端购买入口实现前须审查并部署兼容迁移，不能对已有库重放 schema.sql。**

v0.1.6 单独部署 `database/workspace.sql`：已有团队新增活动与私有创建回执。v0.1.7 部署 `database/members.sql` 的活动成员与邀请命令，并在接受邀请等待队友写入后再次核对截止时间。两个增量都没有修改采购价格字段。

公开测试站已启用 Google 登录。地图发布和私有底图读取已通过本地与托管事务核验，真实登录会话的图片上传仍待验收。采购云端写入、同步 API 和外部主系统联动仍待开发。

本项目的主系统是未来由用户提供的另一套软件。当前独立建立数据模型与运行环境；现有文件没有任何主系统地址、凭据或表依赖。

## 1. 文件与执行边界

| 文件 | 用途 | 当前状态 |
|---|---|---|
| `database/schema.sql` | 新独立数据库的 PostgreSQL 17 基线源文件 | 本地 v0.1.5 已允许实际单价为空；远端仍为 v0.1.3，尚未迁移；源文件本身不是 Supabase CLI 迁移 |
| `database/bootstrap.sql` | 创建团队与首场活动的受控 RPC、私有幂等回执 | 已部署至 staging；独立于七条规划 HTTP 路径 |
| `database/workspace.sql` | 已有团队创建活动的独立受控 RPC 与私有幂等回执 | v0.1.6 已部署；只允许 active owner/admin，原子建立活动及本人 lead |
| `database/members.sql` | 活动名册、邀请创建／接受／撤销、活动成员角色与状态；私有邀请及命令回执 | v0.1.7 已部署；最终接受函数含截止时间复查 |
| `database/venues.sql` | 会场资料和按活动权限读取会场履历 | 已部署至 staging |
| `database/event-maps.sql` | 活动地图发布 RPC、私有底图和活动范围内的快照权限 | 已部署至 staging，依赖 members.sql 和 venues.sql |
| `database/demand-import.sql` | v2 预览、确认和共享待办读取；客户与摊位附件、备注 | 已部署至 staging，迁移 `20261106031521` |
| `database/map-drafts.sql` | 原有地图草稿、追加版本和私有底图底座 | 原按账号边界由 team-map-assets.sql 兼容扩展为团队资产 |
| `database/team-map-assets.sql` | 团队模板／目录、统一能力、活动展厅配置与指定模板修订套用 | v0.1.26 增量；65 项断言、31 项拒绝路径与托管事务角色核验通过，最终部署另记 |
| `api/openapi.json` | OpenAPI 3.1 的 7 条未来 HTTP 路径及命令、数据契约 | 本地 v0.1.7-design 保留可空单价；全部路径仍为 planned，占位主机使用保留的 `.invalid` 域名 |
| `scripts/check-schema.mjs` | 创建临时 PGlite 数据库，装载 DDL、验证约束与 RLS | 已执行；不会连接云数据库 |
| `scripts/check-bootstrap.mjs` / `database/verify-bootstrap.sql` | 本地引导检查／真实数据库事务内角色模拟和回滚检查 | 已执行；不等于真实邮件或 Auth 会话验收 |
| `scripts/check-workspace.mjs` / `database/verify-workspace.sql` | 新增活动的本地检查／托管事务回滚核验 | 35 项本地检查及托管核验通过，真实 Auth 与多连接竞争另验 |
| `scripts/check-members.mjs` / `database/verify-members.sql` | 活动成员的本地检查／托管事务回滚核验 | 81 项本地检查及托管核验通过，真实 Auth 与多连接竞争另验 |
| `scripts/check-event-maps.mjs` / `database/verify-event-maps.sql` | 地图发布、摊位命中区域、权限和幂等核验 | 本地通过，含八种双格的 SQL 与 TypeScript 一致性验证。托管核验通过，临时数据已回滚 |
| `scripts/check-event-maps.mjs` / `database/verify-map-drafts.sql` | 草稿、版本冲突、重试、账号隔离和私有图片核验 | 本地及托管验证通过，临时数据已回滚 |
| `scripts/check-demand-import.mjs` / `database/verify-demand-import.sql` | v2 导入、活动角色、跨厅摊位、重复提交和原子回滚 | 本地及托管验证通过，临时数据已回滚 |
| `src/domain/*` | 当前浏览器演练的纯 TypeScript 业务规则 | 本地可用；不等于服务端鉴权或并发事务 |

运行本地数据库检查：

```sh
npm run test:schema
npm run test:event-maps
```

本地测试专用的 `auth.users`、`auth.uid()` 和角色替身只在检查脚本中创建。staging 基线使用 Supabase 提供的真实对象；不能把本地替身复制到线上。托管数据库角色验证在事务内临时建立测试用户与业务记录并模拟 authenticated 角色，结束后回滚，不创建真实登录会话。

本次锁定 `@electric-sql/pglite 0.5.14`，运行时实际报告 **PostgreSQL 18.6**。DDL 使用 PostgreSQL 17 支持的语法；独立 staging 已完成真实 PostgreSQL 17 部署及部分授权与回滚检查，但这与 PGlite 检查是两组证据。真实 Auth 和两个数据库连接竞争仍需单独验收。[PGlite 官方说明](https://pglite.dev/docs/)明确其单连接特性，所以本地脚本不能证明两个真实会话的竞争行为。

### 已观测的 staging 部署

2026-11-05 查询项目 muatxhjhpynhkpogkbog（stallrun-staging），状态 ACTIVE_HEALTHY，东京区域，PostgreSQL 17.11.0.011。18 张 public 业务表全部启用 RLS；private.bootstrap_receipts 存在。create_team_and_event(uuid,text,text,text) 对 authenticated 开放 EXECUTE，对 anon 拒绝。独立 production 尚未创建。

托管数据库迁移历史已观测到：

| 版本 | 名称 |
| --- | --- |
| 20261103054335 | stallrun_initial_baseline_v013 |
| 20261103054506 | stallrun_team_event_bootstrap_v013 |
| 20261103055813 | stallrun_bootstrap_receipt_policy_v013 |
| 20261105042610 | stallrun_team_event_workspace_v016 |
| 20261105045718 | stallrun_event_members_invites_v017 |
| 20261105050215 | stallrun_member_invitation_expiry_recheck_v017 |
| 20261105143150 | team_venue_catalogue |
| 20261106013755 | publish_activity_map_snapshots |

这些是远端实际记录，不是本地 schema.sql 文件名，也不代表已经建立 Supabase CLI 的本地迁移目录。下一次结构改动先对齐迁移历史，再生成可审查的增量迁移，不在已有库上重复执行一次性基线。

v0.1.5 的可空价差异仍没有远端迁移。v0.1.6 的工作区增量通过 `verify-workspace.sql` 验证。v0.1.7 的成员协作与截止时间复查通过 `verify-members.sql` 核验；全部合成数据回滚。18 张 public 业务表保留 RLS，新增表均在 private，浏览器无直接写入权限。`members.sql` 记录最终定义：已有库以两条远端增量为准，新独立库应用最终定义一次。安全检查没有成员 SQL 权限提示；Auth 的泄露密码防护仍未启用，本轮未修改 Auth 设置。

## 2. 18 张表的职责

| 表 | 主要职责与约束 |
|---|---|
| `teams` | 独立团队边界 |
| `team_members` | 可信团队成员关系；owner / admin / member；active / revoked |
| `events` | 即売会活动；团队归属；活动行上的 `last_revision` |
| `event_members` | 可信活动成员关系；lead / runner / viewer；成员必须属于同一团队 |
| `venues` | 会场，例如 Tokyo Big Sight |
| `halls` | 会场下的展厅。发布迁移确保同一会场内的展厅名称唯一 |
| `map_templates` | 展厅下可重复使用的模板身份。活动草稿发布时建立仅该活动可读的模板身份 |
| `template_versions` | 草稿与已发布版本；BoothCell、生成的 BoothUnit、编号规则和底图 JSON |
| `event_maps` | 某个活动使用的已发布模板完整快照；创建后不能改写 |
| `event_booths` | 活动实际匹配和点击的 BoothUnit；必须精确对应已发布快照 |
| `import_batches` | 导入预览、校验报告、到期时间、提交状态与服务器内容哈希 |
| `source_requests` | 原始需求；只有显式摊位解析信息可调整，原始数量、物品、原始载荷不得覆盖 |
| `booth_tasks` | P0 每条需求一个任务，领取、执行状态、结果状态及 CAS 版本；按摊位聚合展示 |
| `purchase_records` | 每条需求的完整购买结果观察与更正链；只追加、不更新删除 |
| `settlement_versions` | 结算草稿与最终版本；最终版本冻结 |
| `settlement_lines` | 指定购买记录及需求字段的复制快照；最终版本的行不能新增、修改或删除 |
| `operation_receipts` | `opId`、操作人、服务器载荷哈希与原样重放结果 |
| `event_changes` | 每个成功命令一个原子变更批次；活动内提交顺序游标 |

实体 ID 使用 UUID。所有跨业务实体的引用携带 `team_id`，活动范围的引用进一步携带 `event_id`；不能只凭一个客户端提供的 UUID 关联数据。数据库同时验证成员、任务、需求、地图、购买记录和结算所属的团队、活动上下文。

删除策略以保留审计和外键拒绝为主，不用级联删除清空业务历史。成员离开通过 revoked 表示。活动生命周期可标记 archived。真正的数据保留与删除政策属于后续明确设计，不在这次基线中实现。

## 3. 地图编辑对象与活动快照

### v0.1.26 团队资产和活动配置

所有有效团队成员共享读取和编辑团队模板、会场与展厅目录。`owner_id`／`created_by` 和 `saved_by` 保留创建与保存审计，不构成独占编辑权。团队资产与活动草稿仍在 private schema，客户端没有直接写表权。

`get_map_asset_capabilities` 统一返回模板读写、目录管理、活动读取／编辑／发布能力；活动读取依 `can_read_event`，活动配置修改依 `can_manage_event`。细分权限管理界面后置，RPC 和私有 Storage 重新核验当前成员关系。

`event_map_halls` 保存活动加入的展厅、当前草稿及配置修订。`attach_event_map_hall` 加入既有云端展厅，`apply_event_map_template` 按指定共享模板 ID、来源修订和期望配置修订创建活动独立草稿；`source_template_id`、`source_template_revision`、`source_applied_at` 持久记录来源。共享模板修订与下述发布链版本号分开，源内容不回写活动。已发布地图拒绝覆盖。

目录写入使用 `save_map_venue`／`save_map_hall` 的期望修订、操作 ID 和幂等回执。`save_map_draft` 新增可选 `p_image_path`，新客户端明确保留实际路径；旧调用可由服务端解析原图。新上传使用 `teamId/teamId/template-or-eventId/hash`，读取兼容原作者路径及活动沿用的源模板图片。文件仍为私有不可变对象，跨团队／无关活动路径被拒绝。

旧草稿和所有追加历史保留；不能登记为当前云目录的旧 location 文字继续可读，但返回的 `venue_id`／`hall_id` 为空，列入未分配模板等待明确整理。官方市场仅记录未来方向，导入／复制成为本团队资产，不继承来源团队权限。

BoothCell 是编辑器格子，可是单格或 a/b 双格；BoothUnit 是订单匹配和手机点击的实际摊位。已发布模板同时保存格子和由领域函数生成的摊位单元，避免在读历史活动时重新套用已改变的生成规则。

`template_versions.status = published` 后，数据库拒绝对此行的 UPDATE 和 DELETE。创建 `event_maps` 时，触发器只接受已发布版本，复制其 cells、units、rules、background，并校验展厅归属。每个 `event_booths` 的格子标识、后缀、完整编号和点击矩形必须与快照中的一个单元完全一致。

地图与其全部摊位单元必须在一个事务内创建：延迟到提交的约束检查单元总数，缺少任何单元就回滚。因此模板以后变化、应用重新加载、后续服务更新，都不会静默改变已经创建的活动地图。已创建的地图和摊位行不能更新或删除。

格子是归一化矩形，摊位点击区域可以是矩形或带斜线方向和分片标记的三角形。现场使用已存储的摊位编号和点击区域，沿用半开区间规则处理边界。发布命令在 SQL 端校验前缀、编号、重复与重叠，并根据格子和编号规则生成摊位。SHA-256 由数据库从快照生成。

### 发布 RPC

`publish_event_map` 接收团队、活动、操作 ID、会场与展厅、地图名称、格子、编号规则和底图元数据。活动处于 draft、prepared 或 active 时，活跃的团队拥有者、管理员和活动领队可以发布。每场活动的每个展厅可发布一份快照。同一会场、同名展厅会复用云端展厅 ID，其他活动仍各有自己的地图和摊位 ID。活动发布后会出现在会场履历中。

客户端提交 1 至 5000 个格子，格子 JSON 最多 2 MiB。数据库在一个事务内生成并写入版本、地图、全部摊位、活动变更和回执。响应返回 `id`、`hall_id`、`booth_count` 及十进制字符串 `revision`。同一活动的相同操作 ID、操作者和内容可重放原响应，重试时仍会核对权限。会场不可用或底图未上传时返回 `23503`，展厅已有活动地图时返回 `23505`，输入或重放参数无效时返回 `22023`，权限或活动状态不符时返回 `42501`。

地图快照保存 `schemaVersion`、`cells`、`units`、`rules`、`background`。底图文件先通过私有 `stallrun-event-maps` 存储桶上传，接受 PNG、JPEG 或 WebP，最多 8 MiB。数据库核对 `teamId/eventId/operationId` 路径、上传者、文件大小和 MIME 类型。只有活动管理者可以上传。发布前由上传者在仍有管理权限时核对，发布后由有权查看活动的成员读取。无底图文件时可以保留画布宽高，现场仍能读取摊位编辑层。

## 4. 原始需求、现场结果和结算

### 原始需求

导入只是通用 JSON 适配器契约。没有向未知软件发起请求，也没有提前定义对方的数据库结构。

- `source_system` 与 `external_request_id` 要么同时提供，要么同时为空。
- 同一活动内，一组外部身份只能对应一个原始需求。
- 相同身份与相同原始内容再次导入，应在未来提交命令中识别为无变化。
- 相同身份但原始内容已变化，返回明确冲突；P0 不自动覆盖，也不生成另一条重复任务。
- 临时追加需求可不带外部身份。
- 数据库只允许修改 `event_booth_id`、`resolution_note`、`resolved_at`。已有任务使用的摊位关联也受复合外键保护，不能产生悬空映射。

输入中可含未来系统的原始字段，但 `raw_payload` 与外部身份列不向浏览器角色直接授予 SELECT。浏览器只看到白名单投影。导入批次的完整输入只允许事件管理者读取。

M2 首个云导入入口按正整数需求数量、每批最多 200 行实现，与本机演练保持一致。schema.sql 允许 quantity_requested 为 0、import_batches 最多 2000 行属于数据库边界，不能据此宣称应用入口已支持。未知摊位保留原文并等待明确映射，同来源引用改内容不得静默覆盖原需求。现场购买数量或价格偏差则允许保存；不把原始数据映射校验扩展为超预算等业务阻断。

### 完整结果观察与更正链

**P0 的购买记录表示“这条需求当前完整的实际结果”，不是增量数量。**

例：先记录买到 2 本，再更正为 3 本。第二条记录必须指向第一条 `supersedes_record_id`；当前数量是 3，历史仍保存 2。它不能被解释成两次购买合计 5。

一个需求只有一条初始记录，每条记录最多有一个后继，复合外键限制更正发生在同一需求、同一活动。数据库用唯一索引阻止第二条初始记录与分叉；更新删除购买记录也会被拒绝。查询当前结果时选择没有被其他记录替代的链尾。

当前 TypeScript 演练按本地 revision 取最新完整记录；未来 API 必须明确提供 `supersedesRecordId` 并核对当前链尾。两者还没有通过数据库适配器接通，不应直接把本地对象原样当 HTTP 载荷。

任务执行状态与结果状态分离：

| 轴 | 值 |
|---|---|
| 执行 | assigned / en_route / queuing / buying / done |
| 结果 | not_recorded / purchased / partial / unavailable / cancelled |
| 领取 | `assigned_to = null` 表示待领取，独立于 assigned 初始执行状态 |
| 异常 | partial_purchase / over_purchase / price_exceeds_limit |

v0.1.2 起以实际数量整理购买结果。正数量不足需求时为 partial，达到需求时为 purchased，零数量时为 unavailable 或 cancelled。部分购买、超购和超预算允许保存，原因选填，差异单独展示。

**本地 v0.1.5：实际单价改为选填。** 输入未填写、也没有可用预设时，unit_price_minor 保存为 null，不能用 0 代替；明确填写 0 表示免费。有预设时界面可预填，仍允许更改或清空。原始需求的 max_unit_price_minor 保持预算上限语义，不能在导出或差异计算中被改称“已确认实际价格”。

| 实际数量 | 实际单价 | 购买金额 amount_minor | 能否保存现场结果 |
| --- | --- | --- | --- |
| 正数 | null（未知） | null（待补价） | 可以 |
| 正数 | 0（明确免费） | 0 | 可以 |
| 正数 | 已知整数 | 数量 × 单价 | 可以 |
| 0 | null 或已知整数 | 0 | 可以 |

购买记录及结算行都按此规则生成金额。金额统一为整数日元，1 minor unit = 1 日元；非空单价、乘积和汇总不能超过 JavaScript 安全整数。SQL 使用可空 bigint，API 对非空值校验后序列化为整数，对未知值明确输出 null。更正链允许未知价格补为已知值，也允许将错误价格更正为未知；旧记录原值不变。

### 冻结结算

结算行从所引用的购买记录复制数量、可空单价，并复制原始需求的必要字段；客户端不能把自己传入的“汇总金额”当权威数据。草稿可以包含待补价记录；有任一正数量记录的价格或金额未知时，应用生成的草稿合计为 null，并明确提示待补价，不能将已知部分的小计冒充总额。本地基线允许草稿 total_minor 为 null（也用于尚未计算的草稿），后续受控草稿服务负责计算和更新该投影。

最终确认时，SQL 在求和前拒绝任意正数量且单价／金额为空的行，再从行重新汇总；不让 SUM 忽略 null 后形成少计金额。明确免费记录及零数量、单价未知的结果可以形成准确的 0 金额。空结算、已被替代的记录和未知正数金额均不能冻结，但不阻止现场购买结果本身保存。

最终版本及其行均冻结。P0 中，一旦活动存在最终结算，数据库拒绝该活动继续插入购买记录，包括更正记录。未来若要更正，必须另行设计有审计记录的重开与新结算版本流程；当前没有重开命令。结算行变更会锁定父版本行，防止“正在冻结时另一事务悄悄加一行”的竞态。

SQL 在最终确认时进一步要求每条原始需求都有当前有效购买结果、结算行完整覆盖每条当前结果且不能含已被替代的结果；最终确认和购买记录插入使用同一活动行锁，避免并发穿透。未来服务端最终确认命令仍需核对管理权限、预期活动 revision、草稿哈希及异常处理。基线中的触发器不等于这些业务校验已经有 HTTP 实现。

## 5. 身份、RLS 与写入边界

18 张表都启用了 RLS。浏览器 `anon` 角色没有应用表访问权限；`authenticated` 获得有限 SELECT 和成员过滤策略，没有关键表的 INSERT / UPDATE / DELETE 授权，也没有写入策略。

- 团队与活动权限只读数据库里的可信成员关系。
- 用户只能直接读取自己的有效 membership 行；`get_event_members` 单独按活动权限返回显示名、活动角色和状态，管理者可见撤销行及邀请状态，不返回邮箱、令牌或摘要。
- 团队 owner/admin 可读本团队活动；普通成员需要有效活动成员关系。
- runner/viewer 能读取加入活动的日常操作数据；导入完整输入和结算数据只供管理者读取。
- 停用团队成员或活动成员会使后续查询失去访问权限，不依赖用户可改的 JWT user_metadata。
- schema.sql 的内部 helper 均为 SECURITY INVOKER。bootstrap.sql 与 workspace.sql 各自添加窄范围私有 SECURITY DEFINER 命令，验证永久登录账号、固定空 search_path 并显式收紧执行权限。公开 RPC wrapper 使用 SECURITY INVOKER；浏览器没有业务表直接写权限。workspace 创建及重放持有当前 team_members 授权行锁，重放还锁定本人有效 lead 行，直到提交。
- service_role 仅授予服务器，绝不能放进前端配置或浏览器包。它绕过 RLS，所以服务器每次命令仍必须核验当前成员、角色和实体归属。

这遵循 [Supabase RLS 文档](https://supabase.com/docs/guides/database/postgres/row-level-security)对 exposed schema、授权和成员策略的要求。[PostgreSQL 17 行级安全说明](https://www.postgresql.org/docs/17/ddl-rowsecurity.html)明确表所有者和 BYPASSRLS 角色通常绕过策略；因此本地超级用户插入种子数据不能代替 authenticated 角色测试。

未来服务器必须验证真实 Supabase 会话，不能只解析未验证的 JWT，也不能相信请求体里的 actorId、role 或“我是管理员”。接口路径里的 teamId/eventId 同样不构成授权。执行服务端命令后还要返回经过白名单筛选的响应，避免通过共享 event_changes 或操作回执泄漏完整导入载荷。

## 6. 命令事务：幂等、CAS 与提交游标

活动地图发布 RPC 使用下述活动级事务协议。团队引导 RPC 使用独立的私有回执。导入、领取、购买和结算的命令处理仍待实现。

1. 验证会话并得到可信 user ID，开启短事务。
2. 锁定 `events(team_id,id)` 行，事务结束前持有锁；以固定顺序检查并锁定需要的成员关系。
3. 查询同一活动的 `opId` 回执。当前身份、命令类型和服务器 canonical payload hash 一致时重放原结果；任一不同则返回 409。重放前仍校验有效权限。
4. 对需要写入的任务核验归属、操作者与预期版本，执行条件更新。领取还要验证未被他人领取，并且只在收到在线成功回应后显示为成功。
5. 写入业务结果，例如追加更正记录、更新任务投影、创建结算草稿。
6. 插入一个包含整个命令安全变更引用的 `event_changes`。触发器在活动行上将 last_revision 加一并返回新游标。
7. 插入同一个 opId 的 accepted 回执，含服务器算出的 payload_hash、游标和响应，提交事务。

accepted 回执与变更批次以 team_id、event_id、revision、op_id 四字段双向延迟复合外键配对，缺少任一方都不能提交。rejected 回执的 revision 为空，不能与具有正 revision 的变更批次配对。失败事务中的活动计数更新一起回滚。预期业务拒绝可单独保存 rejected 回执；数据库/网络等暂态错误不得伪造“业务已拒绝”，应回滚后由相同 opId 重试。

任务 CAS 的核心形式：

```sql
UPDATE public.booth_tasks
SET assigned_to = $4, version = version + 1, updated_at = now()
WHERE team_id = $1 AND event_id = $2 AND id = $3
  AND assigned_to IS NULL AND version = $5
RETURNING id, version;
```

更新 0 行是冲突或已领取，不能当作成功。任务版本是局部乐观控制，活动 revision 是全局变更游标，二者不能混用。HTTP 使用十进制字符串传递版本和游标，当前演练用的数值 revision 只是本地版本。

### 为什么游标不使用 bigserial

数据库序列的分配顺序并不保证事务提交顺序：较早拿到序号的事务可能最后提交。客户端按“已看到最大号”继续拉取时可能漏掉这笔迟到提交。

这里使用同一个活动行上的 UPDATE 分配 revision，行锁保持到提交。事务 A 分配 r 后，事务 B 在 A 提交或回滚之前不能分配 r+1。因此可见的活动 revision 构成提交顺序；回滚不会留下已经承诺给客户端的半笔变更。每个活动单独排队，不把所有活动锁在同一个全局计数器上。[PostgreSQL 17 显式锁文档](https://www.postgresql.org/docs/17/explicit-locking.html)说明行锁的冲突和持有至事务结束行为。

这是机制推导，不能被本地单连接测试冒充为真实双连接压力验证。未来必须测试两个连接的延迟提交、回滚、死锁重试、断线重放，以及导入与结算并发。事务中不执行远程 HTTP、文件解析或长计算；这些先在事务外完成，再在锁内核验已保存结果。

## 7. 读取、同步与离线冲突

首次加载在同一个 REPEATABLE READ 只读事务内取得白名单快照和活动 cursor。后续读取 `revision > after`，按 revision 升序，每页保留完整命令批次，不能把一笔操作切开。变更内容只带实体类别、ID、upsert/delete 引用；P0 服务协议通过这些引用使本地投影失效并重新读取一致快照，不把它宣传为已经实现的逐行增量复制。

如果未来加入历史清理，低于 retained_from_revision 的游标应得到 410 CURSOR_EXPIRED 并重新取快照。目前变更表是追加且不可删的，尚未实现保留期清理。

已经在线领取的任务，可在未来离线队列中记录购买结果与状态意图；领取与结算冻结不能在离线时获得权威成功。重新连接后按顺序提交原 opId。遇到版本或链尾冲突停下来显示原始需求、本地记录和服务器当前记录，由用户解决，不能最后写入者覆盖一切。网络超时后查询回执或用相同 opId 重试，不能自动生成新 opId 重复购买记录。

浏览器 IndexedDB 演练只证明单设备恢复能力，没有实现这里描述的云同步。

## 8. OpenAPI 路径概览

下列七条路径共用前缀 `/v1/teams/{teamId}/events/{eventId}`，**全部为 planned**。团队引导、活动创建及 v0.1.7 的五个成员／邀请命令是已部署的 Supabase 直接 RPC，不属于这些 HTTP 路径；调用契约见 [环境接入](environment.md#活动成员协作--v017-切片)。

| 方法与后缀 | 契约作用 |
|---|---|
| POST /imports/preview | 通用 JSON 规范化与校验，产生有期限的预览 |
| POST /imports/{previewId}/commit | 以 opId 将已保存预览整体提交 |
| GET /snapshot | 同一事务内的可见状态与游标 |
| GET /changes | 活动提交顺序的安全变更引用 |
| POST /commands | claim_task、set_task_status、record_purchase、create_settlement、finalize_settlement |
| GET /operations/{opId} | 查询断线或超时后不确定的操作结果 |
| GET /settlements/{settlementId}/export | 导出指定已冻结结算的通用 JSON/CSV |

CSV 面向人阅读，未来实现必须处理以 =、+、-、@、Tab、CR 起始的文本单元格，防止表格公式执行。JSON 保存准确身份与值，是交换契约基准。导出不包含向另一软件自动发送的行为；未来需根据实际主系统文档另写适配器。

v0.1.5 规划契约中 RecordPurchaseCommand 的 unitPriceMinor 可省略或为 null，服务端应在计算幂等哈希前统一为 null。PurchaseRecord 的 unitPriceMinor、amountMinor 明确允许 null；SettlementSummary 的草稿 totalMinor 允许 null，finalized 的 totalMinor 必须是准确整数。正式冻结导出中，只有零数量行允许单价为空，其金额仍为 0；不能把待补价的正数量记录导出为已冻结账目。

## 9. 验证证据与剩余门槛

v0.1.26 团队资产检查通过 65 项数据库断言、31 项拒绝路径及托管事务角色核验，临时测试记录回滚。224 项领域测试通过。使用真实浏览器控制器与替代网络传输的共享编辑、套用／保存／发布、新建目录模板、545px／150% 布局 QA 已通过。真实双账号 Auth、Storage 与双设备验收仍待完成；最终构建和部署证据见交付状态。

v0.1.2 实际运行结果为 **50 项检查通过**。覆盖 RLS 开启、无 SECURITY DEFINER、authenticated 直接写入拒绝、原始 payload 隐藏、成员撤销、跨团队/活动外键、地图全量快照、整数金额、可选说明和自动整理购买结果、不可变购买记录及更正链、顺序执行的 CAS、回执/变更配对、失败计数回滚、结算冻结和行锁保护路径。定向回归覆盖最终结算后继续购买、更正链无根环与过时前驱、rejected 回执夹带变更、缺少结果的需求，以及结算遗漏当前结果。

本地 v0.1.5 的 **57 项数据库检查通过**：保留上述 50 项，新增未知价格保存为 null、结算行不接受伪造替代金额、待补价禁止冻结、未知转免费更正保留历史、免费正数量可冻结、零数量未知单价得到 0 合计、已知转未知更正仍可保存等 7 项。该轮仅运行 PGlite，未向托管库执行 SQL。

v0.1.3 后续已将基线和团队引导部署至托管 PostgreSQL 17，并在事务内模拟认证角色验证原子创建、相同请求重放、改负载拒绝、跨账号隔离、成员撤销和直接写表拒绝，最终回滚测试数据。2026-11-05 重新核对 18 张 public 表均启用 RLS、团队引导 RPC 的执行授权和远端迁移记录；邮箱回调也已保存并重载核对。

地图发布的本地及托管事务检查覆盖原样重试、同展厅冲突、跨活动隔离、会场履历和底图访问权限。真实会话的文件上传和两个连接同时发布仍待验收。需求文件导入、七条规划 HTTP 路径、自动同步和外部主系统联动待实现。

后续增量结构或授权变更先复核 [Supabase changelog](https://supabase.com/changelog) 与 [Data API 安全说明](https://supabase.com/docs/guides/api/securing-your-api)，核实 private 不在 exposed schemas，运行目标环境安全顾问与授权测试，再按已观测的远端历史对齐并生成正式迁移。迁移版本只引用实际查询结果。

## v0.1.3 团队引导

历史 v0.1.3 新库部署顺序为当时版本的 schema.sql、bootstrap.sql。后者新增私有 bootstrap_receipts 表和 create_team_and_event 入口。私有表启用 RLS、明确拒绝客户端策略且不授予客户端访问。原 public 业务表仍为 18 张。当前 schema.sql 已含本地 v0.1.5 差异，不能再按此历史顺序对已有 staging 库执行。

运行 npm run test:bootstrap 可检查本地身份替身下的 30 个场景。database/verify-bootstrap.sql 在真实数据库事务内建立临时测试记录，验证完成后全部回滚。真实 Auth、SMTP 和多连接竞争需要单独验收。

## 10. 后续开发中的数据库适配边界

执行顺序、任务拆分和验收条件见 [开发执行计划](development-plan.md)。数据库工作按下列依赖推进：

| 阶段 | 数据库／服务重点 | 需要保留的边界 |
| --- | --- | --- |
| M1 团队与活动空间 | 既有团队单独创建活动，成员名册、邀请／加入、角色和撤销 | 18 表尚无邀请实体；补充明确协议和迁移，保持当前成员关系为授权依据 |
| M2 地图与云导入 | 矩形单／双格、不可变地图快照、受控导入预览与提交 | 多展厅同名摊位不混淆；正整数需求、首版最多 200 行；原始数据不可覆盖 |
| M3 在线协作 | 领取、购买、更正、回执、快照与差异草稿 | 先部署可空价格的增量迁移；版本／游标用十进制字符串；更正引用当前链尾；数量／价格差异及未知价格均可保存 |
| M4 弱网与 PWA | 草稿和 outbox 原子持久化、发送与回执恢复、变更游标 | 复用原 opId，保留本地输入，按真实账号隔离缓存；不离线确认新领取 |
| M5 结算与试用 | 正式冻结、新版本更正、稳定 JSON／CSV 导出、恢复演练 | 旧冻结版不改写；上线前补齐更正流程，不承诺未知主系统已经接通 |

M1 开始前对齐迁移来源，后续每个阶段只增加当前闭环必需的数据结构。外部主系统独立且未提供，不预先依赖它的用户库、字段名或业务 ID。
