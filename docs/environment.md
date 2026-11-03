# StallRun 环境接入与开发顺序

版本 0.1.3，2026-11-03，日本时间。

## 已落地的工程环境

前端使用 Node 24、React、TypeScript 与 Vite。依赖均锁定版本，Supabase 浏览器客户端为 2.118.0。本机需求和购买演练使用 IndexedDB，领域测试使用 Node，数据库检查使用 PGlite。

「账号与环境」页已具备配置检查、邮箱密码登录与注册、会话恢复、退出及受 RLS 控制的团队和活动读取代码。staging 的公开 URL 和 publishable key 已在构建配置中绑定。真实 PostgreSQL 上的团队创建、幂等、RLS 和撤销已验证；邮箱注册、确认回调和真实账号登录仍待验收。

| 环境 | 当前用途 | 数据位置 | 接入状态 |
| --- | --- | --- | --- |
| 本机演练 | 确认地图、清单和购买流程 | 当前浏览器 IndexedDB | 可用 |
| staging | 独立开发与小规模友测 | stallrun-staging，东京，PostgreSQL 17.11 | 18 张业务表与团队创建事务已部署，Auth 公共设置可访问 |
| production | 真实活动 | 后续独立项目 | staging 核验后建立 |

## 激活 staging

1. 项目已在用户现有组织 Tongyi butsuryuu 创建，项目引用 muatxhjhpynhkpogkbog。区域为东京，PostgreSQL 17.11。Sites 站点当前接入这个 staging。
2. database/schema.sql 与 database/bootstrap.sql 已部署。真实实例运行 database/verify-bootstrap.sql，验证权限与原子创建后回滚全部临时数据。安全 advisors 最终结果以本轮交付状态记录。
3. 核对 Auth 的站点 URL 与精确允许的回调地址。本站为 https://stallrun.itsuchabeautifulday.chatgpt.site/。首次采用邮箱密码与邮箱确认，注册邮件发送配置在真实友测前验证。
4. .env.staging 保存可公开的项目 URL、publishable key 和 staging 环境名，开发与构建命令默认读取。可用被 Git 忽略的 .env.local 做本机覆盖。Vite 会在构建时编译公开配置，修改后需要重新构建并发布。
5. 用两个测试账号完成注册、确认邮箱、登录、刷新恢复、退出与跨团队读取验证。会话按项目与环境分别存储。本机演练中的示例记录继续只供本机演练。

浏览器只接收公开 URL 与 publishable key。配置解析会拒绝 service-role、secret key、HTTP 地址、带账号密码或路径参数的 URL。公开配置存在仅代表可以发起连接，成功读取后才显示已连接。网络或数据库权限错误应显示对应状态。

## 下一步开发切片

| 次序 | 可交付范围 | 可运行验收 |
| --- | --- | --- |
| 1 | 建立独立 staging，验证登录和只读 RLS | 两个账号登录和退出，跨团队记录不可见，撤销成员后读取失效 |
| 2 | 受控创建团队与首场活动 | 单个服务端事务创建 owner、团队、活动与 lead，重试不重复，普通用户无法提升既有团队权限 |
| 3 | 活动地图与需求提交 | 复制固定地图快照，导入保留原需求，未匹配行可核对，重复清单可识别 |
| 4 | 在线领取与购买记录 | 两设备同时领取结果明确，购买差异可保存与对照，失败输入可恢复 |
| 5 | 结算与弱网恢复 | 在线复核并生成固定版本，断网记录恢复后可上传，同一事实只接受一次 |

浏览器通过 RLS 读取团队和活动，通过 create_team_and_event 创建自己的团队与首场活动。此命令在一次事务中写入团队、owner、活动、lead 与私有回执，使用已认证账号及按账号隔离的操作 ID。业务表没有向浏览器开放直接写权限。地图、任务和购买命令仍待实现，实时提示在基本在线闭环验收后接入。

主系统的资料到位后再确定 adapter 字段映射。地图、脱敏需求和首批设备样本可以在第三个切片开始前提供。

## 受控创建接口

Supabase RPC 名称为 create_team_and_event，要求永久登录账号。参数包括 p_operation_id（UUID）、p_team_name（最多 120 字）、p_event_name（最多 200 字）和 p_display_name（最多 80 字）。调用人来自数据库验证后的 JWT，客户端没有传入其他人的账号 ID。

返回 teamId、eventId 和 duplicate。相同账号、相同操作 ID 与相同参数返回原有团队和活动。相同操作 ID 对应不同参数会拒绝；原 owner 或 lead 成员已撤销时旧回执也会拒绝。创建中途失败时整批回滚。

控制台邮箱回调配置仍待完成。当前云浏览器经 GitHub 登录 Supabase 时收到 GitHub 的浏览器异常页面，未取得控制台会话。公开 Auth 设置已确认邮箱注册启用、邮箱确认开启。

## 执行命令

```sh
npm ci
npm run dev
npm run check
npm run build
```

验证已覆盖本机领域、PostgreSQL/WASM、托管 PostgreSQL 17 的权限和受控创建，以及 Auth settings HTTP 连通性。真实 Auth 会话、邮箱确认、多连接竞争和真机网络验收单独记录。

参考资料随实施核对，包括 [Supabase 密码登录](https://supabase.com/docs/reference/javascript/auth-signinwithpassword)、[会话事件](https://supabase.com/docs/reference/javascript/auth-onauthstatechange)、[发布用密钥](https://supabase.com/docs/guides/getting-started/api-keys) 与 [Data API 授权](https://supabase.com/docs/guides/api/securing-your-api)。
