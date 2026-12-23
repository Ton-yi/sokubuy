# StallRun 环境接入与开发顺序

本文随 v0.1.31 工程维护核对，日期为 2026-11-10（日本时间）。数据库以兼容增量演进；当前已部署版本、迁移与实际验证以 [交付状态](implementation-status.md) 为准。新会话准备源码和开发环境请先读 [云端开发与接续](cloud-development.md)。下文标注日期的验证是历史证据，不代表本次已重新完成真实账号或双设备验收。

「地图与模板」`#maps` 已实现团队会场／展厅目录、共享模板及活动地图配置。所有有效团队成员可读写团队模板与目录，作者仅用于审计；活动配置按服务端活动能力读取和修改。统一能力入口已接入，细分权限界面后置。私有图片共享读取兼容原作者路径；个人绘制预设仍按账号隔离。
## 公开试用与 Google 登录

站点根路径是独立登录入口。邮箱验证和 Google 的 PKCE 回调都返回发起登录的来源。Supabase 回调允许列表包含 `https://skby.app/`、`https://preview.skby.app/`、`https://s.bbeday.cc/` 及原 Sites 根地址。邀请凭据留在原标签页，完成登录后再由受邀者确认。更换站点来源时，浏览器会话与本机演练按来源分别保存。

StallRun 的 Google Web OAuth 客户端配置如下。

| Google Auth Platform 字段 | 值 |
| --- | --- |
| 应用类型 | Web application |
| 授权 JavaScript 来源 | `https://skby.app`、`https://preview.skby.app`、`https://s.bbeday.cc` |
| 授权重定向 URI | `https://muatxhjhpynhkpogkbog.supabase.co/auth/v1/callback` |

将 Client ID 与 Client Secret 直接保存在 [Supabase 的 StallRun Google 提供方设置](https://supabase.com/dashboard/project/muatxhjhpynhkpogkbog/auth/providers?provider=Google)。2026-11-10 重新读取公开 Auth settings：Google 与邮箱提供方均已启用，注册开放，邮箱确认仍开启。这仅验证提供方配置与读取连通性，真实 Google 授权回跳、注册邮件送达和双设备登录仍须单独验收。配置步骤参考 [Supabase Google 登录](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) 和 [SMTP 说明](https://supabase.com/docs/guides/auth/auth-smtp)。

手机通过 Safari 或 Chrome 添加到主屏幕，从 StallRun 图标启动。manifest 使用 standalone 模式，Service Worker 仅提供断网提示。活动和账号操作使用实时网络请求。

## 已落地的工程环境

前端使用 Node 24、React、TypeScript 与 Vite。依赖均锁定版本，Supabase 浏览器客户端为 2.118.0。本机需求和购买演练使用 IndexedDB，领域测试使用 Node，数据库检查使用 PGlite。

「账号与环境」页提供配置检查、邮箱密码登录与注册、会话恢复、退出及受 RLS 控制的团队／活动选择和本人角色。staging 的公开 URL 和 publishable key 已在构建配置中绑定。既有团队引导的真实 PostgreSQL 创建、幂等、RLS 和撤销已验证；邮箱回调配置已保存并重新加载确认。已有团队创建活动与活动成员协作已接入；迁移、部署和验证单独记录；注册邮件、确认跳转和真实账号会话仍待端到端验收。

| 环境 | 当前用途 | 数据位置 | 接入状态 |
| --- | --- | --- | --- |
| 本机演练 | 确认地图、清单和购买流程 | 当前浏览器 IndexedDB | 可用 |
| staging | 独立开发与小规模友测 | stallrun-staging，东京 | 团队、活动、共享地图、私有底图、清单与合言葉已接入；当前健康、版本和迁移以实际查询及交付状态为准 |
| production | 真实活动 | 后续独立项目 | staging 核验后建立 |

## staging 配置与待验收项

1. 项目已在用户现有组织 Tongyi butsuryuu 创建，项目引用 muatxhjhpynhkpogkbog。区域为东京，PostgreSQL 17.11。Sites 站点当前接入这个 staging。
2. v0.1.3 的数据库基线与 `database/bootstrap.sql` 已部署，早期托管事务验证的临时数据均回滚。后续工作区、成员、地图、团队资产、合言葉等使用独立兼容增量。不要在已有实例重跑 `database/schema.sql`；本地基线不证明远端已有相同购买价格语义。待补价兼容的实际迁移和验证结果以本轮交付状态为准。
3. Supabase 回调允许列表包含 `https://skby.app/`、`https://preview.skby.app/`、`https://s.bbeday.cc/` 及原站点，详见 [域名配置](domain-setup.md)。真实 Google 授权、注册邮件和确认跳转待友测验收。
4. .env.staging 保存可公开的项目 URL、publishable key 和 staging 环境名，开发与构建命令默认读取。可用被 Git 忽略的 .env.local 做本机覆盖。Vite 会在构建时编译公开配置，修改后需要重新构建并发布。
5. 用两个测试账号完成注册、确认邮箱、登录、刷新恢复、退出与跨团队读取验证。会话按项目与环境分别存储。本机演练中的示例记录继续只供本机演练。

工作区选择按项目和账号分别保存，刷新先重新读取有权访问的团队、活动和本人成员角色，再恢复有效选择。退出、换账号或重新读取发现成员已失权时，清除当前上下文；本机购买演练不随云活动选择而切换或上传。已确认的团队拥有者／管理员可在原团队新增活动，成功后收起表单并选中新活动。

浏览器只接收公开 URL 与 publishable key。配置解析会拒绝 service-role、secret key、HTTP 地址、带账号密码或路径参数的 URL。公开配置存在仅代表可以发起连接，成功读取后才显示已连接。网络或数据库权限错误应显示对应状态。

公开站点提供登录与本机演练。团队和活动数据须由已登录账号按成员权限访问。活动邀请由邀请者手动复制分享，受邀者登录后确认加入。

### 早期迁移记录（历史）

以下是 2026-11-05 核对的早期托管迁移，并非当前完整清单。之后地图、团队资产、合言葉等迁移及本轮兼容工作见 `supabase/migrations/` 与 [交付状态](implementation-status.md)；操作前仍须读取远端实际迁移记录。

| 版本 | 名称 |
| --- | --- |
| 20261103054335 | stallrun_initial_baseline_v013 |
| 20261103054506 | stallrun_team_event_bootstrap_v013 |
| 20261103055813 | stallrun_bootstrap_receipt_policy_v013 |
| 20261105042610 | stallrun_team_event_workspace_v016 |
| 20261105045718 | stallrun_event_members_invites_v017 |
| 20261105050215 | stallrun_member_invitation_expiry_recheck_v017 |

## 下一步开发切片

按 [开发执行计划](development-plan.md) 执行。团队／活动、成员管理、地图资产、活动配置与共享清单已实现；真实账号／双设备的完整验收仍需完成。下一阶段结合实际跑摊设计推进在线领取、购买、更正与及时协作，不能把本机演练当作已接通线上写入。邀请链接由邀请者手动分享，自动邀请邮件后置。

主屏幕安装与 M2 地图快照、v2 需求云导入已交付。后续为 M3 在线任务、购买记录和差异／草稿 → M4 弱网恢复 → M5 最终结算、更正、导出与小规模试用；具体完成边界以交付状态为准。

浏览器通过 RLS 读取团队、活动及本人成员角色，通过 `create_team_and_event` 创建自己的团队与首场活动。既有 `create_team_event` 用于已有团队新增活动，不能由普通成员创建或自行提升权限。团队／活动、成员、地图资产和发布命令均通过受控 RPC 执行，业务表没有向浏览器开放关键写权限。任务领取与购买命令仍待实现，实时提示在基本在线闭环验收后接入。

主系统的资料到位后再确定 adapter 字段映射。M2 使用真实或明确标记的样本地图及脱敏需求，M3 起补充手机与双设备场景。

## 受控创建接口

### 新团队与首场活动

Supabase RPC 名称为 create_team_and_event，要求永久登录账号。参数包括 p_operation_id（UUID）、p_team_name（最多 120 字）、p_event_name（最多 200 字）和 p_display_name（最多 80 字）。调用人来自数据库验证后的 JWT，客户端没有传入其他人的账号 ID。

返回 teamId、eventId 和 duplicate。相同账号、相同操作 ID 与相同参数返回原有团队和活动。相同操作 ID 对应不同参数会拒绝；原 owner 或 lead 成员已撤销时旧回执也会拒绝。创建中途失败时整批回滚。

2026-11-05 已确认该 RPC 存在，`authenticated` 角色具备执行权限，`anon` 不具备执行权限。公开 Auth 设置已确认邮箱注册启用、邮箱确认开启；控制台邮箱回调已完成配置。

### 已有团队新增活动 · v0.1.6 切片

Supabase RPC 为 `create_team_event`，参数为 `p_operation_id`（UUID）、`p_team_id`（UUID）、`p_event_name`（最多 200 字）。要求永久登录账号和目标团队的 active owner／admin 身份；服务端验证调用人，不接收可伪造的角色参数。

命令在一次事务中创建活动及调用人的 lead 成员关系，返回 `teamId`、`eventId` 和 `duplicate`。同账号、同操作 ID、同参数重试返回原活动；同操作改内容拒绝，重放也重新检查当前权限，不能借旧回执恢复已撤销权限。

客户端提交前将原操作与输入按项目、账号保存在会话存储。连接中断或结果未知时保留原请求，恢复后核对同一次创建，不另发新操作；成功后收起表单并选中新活动。该接口、私有回执和验证脚本独立于基线，托管部署证据见交付状态。

## 活动成员协作 · v0.1.7 切片

入口为「账号与环境」→选择当前活动→成员协作。成员名册按角色返回白名单字段：显示名、活动角色和状态，不返回邮箱、邀请摘要或原始凭据。活动有效成员可读当前有效名册，团队拥有者／管理员与该活动有效领队可核对管理范围内的撤销成员及邀请。

| RPC | 用途与边界 |
| --- | --- |
| `get_event_members` | 验证团队／活动当前访问权限，读取安全名册与本人可用的管理权限 |
| `create_event_invitation` | 有效管理者创建 runner／viewer 单次邀请；有效期由服务端固定为 24 小时 |
| `accept_event_invitation` | 永久登录账号明确接受；新外来者以仅活动 `event_guest` 加入，不因此取得正式团队成员权限，保留已有有效团队角色和显示名 |
| `revoke_event_invitation` | 管理者撤销待接受邀请；旧链接不能继续加入 |
| `update_event_member` | 核对期望角色／状态，按当前权限调整活动角色、撤销或明确恢复；原操作幂等重试 |

客户端用 32 字节随机数生成邀请凭据，邀请地址采用 `#join=<64 位十六进制凭据>`，不把凭据放进查询参数。服务端只保存 SHA-256 摘要。邀请单次使用，由邀请者复制分享；链接不是邮件发送或自动加入操作。登录／注册完成后，接受者仍需明确点击接受，成功后选中加入的活动。

邀请接受时重新验证有效期、未撤销状态、邀请者当前授权和接受者成员状态。邀请不能提升团队角色，不能恢复已撤销的团队或活动成员。已接受邀请仅允许原接受者在成员仍有效时核对重试，不改写其当前活动角色；其他账号不能复用。已撤销活动成员的明确恢复由团队 owner／admin 执行，并要求其团队成员关系仍有效。

活动 lead 只管理 runner／viewer；团队 owner／admin 还可管理活动 lead，保护最后一位有效活动 lead，禁止本人通过此入口变更权限。角色与状态采用期望值核对，避免旧页面覆盖新结果；响应未知时保留按项目、账号分区的原操作与输入核对。团队角色／拥有权管理及最后团队 owner 保护不属于此活动接口，留到后续独立切片。

成员协作早期切片 SQL 为 `database/members.sql`，迁移编号、实际核验和发布结果见 [交付状态](implementation-status.md)。不在已有库重跑 `schema.sql`，也不据该历史成员切片推断远端购买价格语义；当前可空价兼容结果见 v0.1.31 交付记录。真实邮件、Auth 与两个设备的完整邀请 UI 验收单独记录。

## 执行命令

```sh
npm ci
npm run dev
npm run check
npm run build
```

验证已覆盖本机领域、PostgreSQL/WASM、托管 PostgreSQL 17 的权限和受控创建，以及 Auth settings HTTP 连通性。真实 Auth 会话、邮箱确认、多连接竞争和真机网络验收单独记录。

参考资料随实施核对，包括 [Supabase 密码登录](https://supabase.com/docs/reference/javascript/auth-signinwithpassword)、[会话事件](https://supabase.com/docs/reference/javascript/auth-onauthstatechange)、[发布用密钥](https://supabase.com/docs/guides/getting-started/api-keys) 与 [Data API 授权](https://supabase.com/docs/guides/api/securing-your-api)。
