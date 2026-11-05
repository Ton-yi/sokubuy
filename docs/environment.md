# StallRun 环境接入与开发顺序

应用版本 0.1.6，远端基于 0.1.3 加独立活动工作区增量；文档核对日期 2026-11-05，日本时间。本轮迁移与核验结果见 [交付状态](implementation-status.md)。

## 已落地的工程环境

前端使用 Node 24、React、TypeScript 与 Vite。依赖均锁定版本，Supabase 浏览器客户端为 2.118.0。本机需求和购买演练使用 IndexedDB，领域测试使用 Node，数据库检查使用 PGlite。

「账号与环境」页提供配置检查、邮箱密码登录与注册、会话恢复、退出及受 RLS 控制的团队／活动选择和本人角色。staging 的公开 URL 和 publishable key 已在构建配置中绑定。既有团队引导的真实 PostgreSQL 创建、幂等、RLS 和撤销已验证；邮箱回调配置已保存并重新加载确认。本轮新增已有团队创建活动，部署和验证单独记录；注册邮件、确认跳转和真实账号会话仍待端到端验收。

| 环境 | 当前用途 | 数据位置 | 接入状态 |
| --- | --- | --- | --- |
| 本机演练 | 确认地图、清单和购买流程 | 当前浏览器 IndexedDB | 可用 |
| staging | 独立开发与小规模友测 | stallrun-staging，东京，PostgreSQL 17.11 | ACTIVE_HEALTHY；18 张业务表全部启用 RLS，团队创建 RPC 和邮箱回调已配置 |
| production | 真实活动 | 后续独立项目 | staging 核验后建立 |

## staging 配置与待验收项

1. 项目已在用户现有组织 Tongyi butsuryuu 创建，项目引用 muatxhjhpynhkpogkbog。区域为东京，PostgreSQL 17.11。Sites 站点当前接入这个 staging。
2. v0.1.3 的数据库基线与 `database/bootstrap.sql` 已部署。真实实例运行 `database/verify-bootstrap.sql`，验证权限与原子创建后回滚全部临时数据。当前 `database/schema.sql` 还包含后续可空购买价格的目标设计，不能重新运行到已有实例；本轮活动创建使用独立 `database/workspace.sql` 增量，不改变远端购买价格语义。迁移和安全 advisors 最终结果以本轮交付状态记录。
3. 2026-11-05 已登录 Supabase 控制台，Site URL 保持 `https://stallrun.itsuchabeautifulday.chatgpt.site/`，回调允许列表保留原地址并增加精确地址 `https://s.bbeday.cc/`，保存后重新加载确认生效。新域名已绑定站点，DNS 和证书尚待验证，详见 [域名配置](domain-setup.md)。首次采用邮箱密码与邮箱确认；注册邮件与确认跳转仍在真实友测前验收。
4. .env.staging 保存可公开的项目 URL、publishable key 和 staging 环境名，开发与构建命令默认读取。可用被 Git 忽略的 .env.local 做本机覆盖。Vite 会在构建时编译公开配置，修改后需要重新构建并发布。
5. 用两个测试账号完成注册、确认邮箱、登录、刷新恢复、退出与跨团队读取验证。会话按项目与环境分别存储。本机演练中的示例记录继续只供本机演练。

工作区选择按项目和账号分别保存，刷新先重新读取有权访问的团队、活动和本人成员角色，再恢复有效选择。退出、换账号或重新读取发现成员已失权时，清除当前上下文；本机购买演练不随云活动选择而切换或上传。已确认的团队拥有者／管理员可在原团队新增活动，成功后收起表单并选中新活动。

浏览器只接收公开 URL 与 publishable key。配置解析会拒绝 service-role、secret key、HTTP 地址、带账号密码或路径参数的 URL。公开配置存在仅代表可以发起连接，成功读取后才显示已连接。网络或数据库权限错误应显示对应状态。

Sites 私有访问限制与 StallRun Auth 独立。测试者先要具备站点访问权限，再用 StallRun 账号加入团队；邀请链接不改变站点受众。当前不开放站点或发送邀请。

### 已部署迁移

2026-11-05 已核对以下托管迁移；工作区增量的回滚核验结果见 [交付状态](implementation-status.md)：

| 版本 | 名称 |
| --- | --- |
| 20261103054335 | stallrun_initial_baseline_v013 |
| 20261103054506 | stallrun_team_event_bootstrap_v013 |
| 20261103055813 | stallrun_bootstrap_receipt_policy_v013 |
| 20261105042610 | stallrun_team_event_workspace_v016 |

## 下一步开发切片

按 [开发执行计划](development-plan.md) 执行。M1 的本轮切片为团队／活动选择、本人角色，以及已有团队新增活动。下一切片接入名册、受控邀请加入、角色变更与撤销；邀请链接先由用户手动分享，自动邀请邮件后置。真实账号验收与 M1 一起闭环，不因首个工作区切片完成而把整个 M1 标为完成。

后续顺序为 M2 活动地图快照与需求云导入 → M3 在线任务、购买记录和差异／草稿 → M4 PWA 与弱网恢复 → M5 最终结算、更正、导出与小规模试用。完整地图编辑器不作为首条协作流程的前置条件。

浏览器通过 RLS 读取团队、活动及本人成员角色，通过 `create_team_and_event` 创建自己的团队与首场活动。本轮的 `create_team_event` 用于已有团队新增活动，不能由普通成员创建或自行提升权限。两个命令分别维护按账号隔离的私有操作回执，业务表没有向浏览器开放直接写权限。地图、任务和购买命令仍待实现，实时提示在基本在线闭环验收后接入。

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

## 执行命令

```sh
npm ci
npm run dev
npm run check
npm run build
```

验证已覆盖本机领域、PostgreSQL/WASM、托管 PostgreSQL 17 的权限和受控创建，以及 Auth settings HTTP 连通性。真实 Auth 会话、邮箱确认、多连接竞争和真机网络验收单独记录。

参考资料随实施核对，包括 [Supabase 密码登录](https://supabase.com/docs/reference/javascript/auth-signinwithpassword)、[会话事件](https://supabase.com/docs/reference/javascript/auth-onauthstatechange)、[发布用密钥](https://supabase.com/docs/guides/getting-started/api-keys) 与 [Data API 授权](https://supabase.com/docs/guides/api/securing-your-api)。
