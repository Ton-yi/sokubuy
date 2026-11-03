# StallRun 环境接入与开发顺序

版本 0.1.2，2026-11-03，日本时间。

## 已落地的工程环境

前端使用 Node 24、React、TypeScript 与 Vite。依赖均锁定版本，Supabase 浏览器客户端为 2.118.0。本机需求和购买演练使用 IndexedDB，领域测试使用 Node，数据库检查使用 PGlite。

「账号与环境」页已具备配置检查、邮箱密码登录与注册、会话恢复、退出及受 RLS 控制的团队和活动读取代码。当前公开部署没有填入 StallRun 的云配置，页面显示待接通。真实注册、邮箱确认和跨账号隔离尚待独立实例验收。

| 环境 | 当前用途 | 数据位置 | 接入状态 |
| --- | --- | --- | --- |
| 本机演练 | 确认地图、清单和购买流程 | 当前浏览器 IndexedDB | 可用 |
| staging | 独立开发与小规模友测 | 独立 StallRun Supabase 项目，优先东京 | 项目待创建，客户端接入代码已准备 |
| production | 真实活动 | 后续独立项目 | staging 核验后建立 |

## 激活 staging

1. 指定项目归属组织。当前查到的组织为 Tongyi butsuryuu，尚未建立 StallRun 项目。创建前由工具核实成本，按工具返回的费用确认流程处理。
2. 新项目就绪后检查其数据库版本和空库状态，在该隔离实例审查并应用 database/schema.sql。运行 advisors 和目标数据库的约束、GRANT、RLS 检查。
3. 核对 Auth 的站点 URL 与精确允许的回调地址。本站为 https://stallrun.itsuchabeautifulday.chatgpt.site/。首次采用邮箱密码与邮箱确认，注册邮件发送配置在真实友测前验证。
4. 将 .env.example 复制为被 Git 忽略的 .env.local，填写独立项目的 HTTPS URL、publishable key 与 staging 环境名。Vite 会在构建时编译公开配置，修改后需要重新构建并发布。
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

当前 SQL 只向浏览器提供受 RLS 约束的读取权限。团队与首场活动的创建需要补充受控命令，当前账号页尚无创建入口。地图、任务和购买的命令 API 尚处于规划阶段。实时提示在基本在线闭环验收后接入。

主系统的资料到位后再确定 adapter 字段映射。地图、脱敏需求和首批设备样本可以在第三个切片开始前提供。

## 执行命令

```sh
npm ci
npm run dev
npm run check
npm run build
```

本轮验证只覆盖本机领域、PostgreSQL/WASM 约束与桌面浏览器演练。staging 的身份、邮箱、RLS、多连接竞争和真机网络验收单独记录。

参考资料随实施核对，包括 [Supabase 密码登录](https://supabase.com/docs/reference/javascript/auth-signinwithpassword)、[会话事件](https://supabase.com/docs/reference/javascript/auth-onauthstatechange)、[发布用密钥](https://supabase.com/docs/guides/getting-started/api-keys) 与 [Data API 授权](https://supabase.com/docs/guides/api/securing-your-api)。
