# 从 Sites 迁出与上线验收

## 源码与运行位置

| 项目 | 位置与用途 |
| --- | --- |
| 独立开发仓库 | [Ton-yi/sokubuy](https://github.com/Ton-yi/sokubuy)，私有。开发使用 `main`。 |
| 迁出前的应用 | v0.1.106，Sites 发布 112，`b7a4c23be6d55445beb542f2ed57f0f3d93aa13f`。原仓库只有 main，无历史标签。 |
| 迁出前的文件树 | `625a432d1530ee55dade56d464e96859a6fa4226`，747 个文件，116 笔提交。独立基线标签为 `sites-baseline-v0.1.106`。 |
| 独立预览 | [sokubuy-preview.bbeday.cc](https://sokubuy-preview.bbeday.cc/)，账号内专用 Cloudflare Worker `sokubuy-preview`（`main` 分支自动发布；PR 分支自动生成 `https://*-sokubuy-preview.tongyi.workers.dev/` 预览链接）。 |
| 现行正式入口 | [s.bbeday.cc](https://s.bbeday.cc/)，由 Sites 承载。原记录是指向 `custom-domains.chatgpt.site` 的 DNS-only CNAME，TTL Auto。 |
| 数据和身份 | 现行东京 Supabase 项目 `muatxhjhpynhkpogkbog`，包括 Auth、PostgreSQL、Storage、Realtime、推送函数与定时任务。源码恢复和数据库备份分别管理。 |

导入任务已从 GitHub 重新检出独立基线，核对 116 笔提交、747 个文件、完整文件树及 Git 对象完整性；原 GitHub 初始化提交已保留。[GitHub 导入和检出记录](https://github.com/Ton-yi/sokubuy/actions/runs/44463026784)

核对源码请从 GitHub 新检出，运行 `git rev-parse 'sites-baseline-v0.1.106^{commit}'` 和 `git rev-parse 'sites-baseline-v0.1.106^{tree}'`，对照上表。基线文件数用 `git ls-tree -r --name-only sites-baseline-v0.1.106` 核对。后续提交可以包含迁移脚本，也应保留 GitHub 创建仓库时的初始化提交 `9dc6924ccb22edfac8dee7a01525d89b37f115e5`。准备开发机见[本地开发说明](cloud-development.md)。

## 独立预览验收

前端的 `staging` 配置指向现行共享数据。使用独立测试团队、测试活动和两名测试成员。记录账号代称、活动、设备、部署版本及观察结果。以下是正式换域前的实际操作。

| 项目 | 验证方法 |
| --- | --- |
| OAuth 与邮箱 | 在 Supabase Auth 的 Redirect URLs 保留正式根地址，追加精确的 `https://sokubuy-preview.bbeday.cc/` 与 PR 分支预览通配 `https://*-sokubuy-preview.tongyi.workers.dev/`。用预览发起 Google 登录，另用测试邮箱完成注册验证或登录，确认最终回到预览根地址，刷新后仍是同一账号。 |
| 业务读写与图片 | A 创建测试活动和任务、上传图片并记录购买，刷新后重新打开。B 在自己会话核对任务、购买结果及图片。 |
| Realtime 与推送 | 两名成员同时打开同一测试活动，发送消息或更新任务并观察另一端能否自动刷新。使用支持的平台，从预览来源重新订阅通知，验证锁屏收到、点开回到正确活动。 |
| 手机 PWA | 从预览安装到主屏幕，确认图标、独立启动、离线壳及重连。发布后再次打开，核对更新行为与尚待同步的记录。手机系统的权限与离线数据按来源分别保存。 |

2026-11-19 已验证允许列表。对失效测试邮箱链接，Supabase 将预览和正式来源分别重定向到各自的根地址，未列入的测试来源则回到旧 Sites 平台地址。该验证没有发送邮件或创建账户。从预览发起的 Google OAuth 请求返回 302 至 accounts.google.com，所带回调指向现东京项目。用户完成 Google 授权或点开真实注册邮件后取得会话的流程仍待验收。

Google OAuth 仍由该 Supabase 项目的 `/auth/v1/callback` 接收。应用传给 Supabase 的 `redirectTo` 和邮箱确认地址根据当前页面来源生成。配置入口为 [Supabase Auth URL Configuration](https://supabase.com/dashboard/project/muatxhjhpynhkpogkbog/auth/url-configuration)。本机的 `/#field` 演练可检查交互，共享业务验收使用真实测试会话。[Supabase 回跳配置](https://supabase.com/docs/guides/auth/redirect-urls)

## 正式域名与回滚

1. 完成上表验收，留存目标 Git SHA、Cloudflare Worker 部署版本、现行 Sites 版本和原 DNS 信息。在正式同源上提前确认待同步队列并完成同步。
2. 将验收通过的同一份产物部署至正式 Worker。安排短切换窗口，将 Supabase Auth 的默认 Site URL 更新为 `https://s.bbeday.cc/`，再次验证无显式回跳目标时也能返回正式入口。按 Cloudflare 自定义域名规则将 `s.bbeday.cc` 从原 CNAME 改绑至正式 Worker。保留原 Sites 发布与可恢复的域名配置。
3. 从 HTTPS 验证证书、入口、静态资源、登录回跳、同源旧 service worker 更新以及已有用户的本机草稿，再用测试活动验证线上读写。记录正式域名切换时间与验证结果。
4. 如需回切，解除新 Worker 的正式域名关联，恢复原 Sites 绑定及上述 DNS-only CNAME，核对证书和正式首页。Cloudflare 内部版本回退可切回上一份已验证部署。恢复前端不会回退期间已经写入 Supabase 的交易。

## 当前预览发布与复现

预览的首次部署直接使用 v0.1.106 的 `dist/`。Cloudflare 版本 `b2140506-7b22-4374-84d2-ead0d980af92`，部署 `9f990888-a9ae-45ac-b7a4-863368c2f26f`。HTTPS 首页、SPA 深链接、安装清单及 service worker 已检查，线上 38 份静态文件与本地构建逐字节一致。已打开登录页及本机现场演练。GitHub 上独立的 Chromium 空会话实际验证了 service worker 注册并接管、在线刷新、断网后显示“暂时连不上网络”、恢复网络后自动回到登录页，以及同版本更新检查。真实用户登录、两端业务操作、手机安装、跨版本更新和锁屏通知仍须在预览中确认。[预览 PWA 验收记录](https://github.com/Ton-yi/sokubuy/actions/runs/44463984091)

在 Node 24.22 或更新的 24.x 上，从仓库根目录执行以下命令。首次本机验证使用 Node 24.22.3，全新安装依赖后通过 559 项领域测试、TypeScript、PGlite 集成和生产构建。应用开发与发布工具使用各自的锁文件。

```sh
npm run dev:setup
npm --prefix deploy/preview ci
npm --prefix deploy/preview run check
npm --prefix deploy/preview run deploy
npm --prefix deploy/preview run preview
```

GitHub Actions 对推到 main 的提交和面向 main 的拉取请求跑同一套安装、检查、构建和 Cloudflare 打包预检。迁移后的首次 main 提交 `b5bd6c8ef9f50ecb3889a3aa90efb61a749a5429` 已在全新 GitHub 运行器通过全部步骤。[GitHub 构建记录](https://github.com/Ton-yi/sokubuy/actions/runs/44463386383)

`deploy` 发布到 `sokubuy-preview` 共享预览（`https://sokubuy-preview.bbeday.cc/`），`preview` 按当前分支发布独立 Worker Preview（`https://*-sokubuy-preview.tongyi.workers.dev/`）。`deploy/preview/cloudflare.config.ts` 保持 `workersDev: false`（不暴露 `sokubuy-preview.tongyi.workers.dev`），开启 `previewUrls: true` 以启用 `tongyi.workers.dev` 下的分支／版本预览地址。本机先登录自己的 Cloudflare 账号；在 CI 里通过环境注入 `CLOUDFLARE_ACCOUNT_ID` 与限该账户的 Workers Scripts Write 令牌。域名已绑定，发布静态内容无需 DNS 写权限。Cloudflare Workers Builds 已连接私有仓库 `Ton-yi/sokubuy`，根目录为 `/`：

- `main` 分支：构建命令 `npm run dev:setup && npm --prefix deploy/preview ci`，部署命令 `npm --prefix deploy/preview run deploy`。
- PR / 非主分支预览（`previews_enabled: true`）：构建命令 `npm run dev:setup && npm --prefix deploy/preview ci`，部署命令 `npm --prefix deploy/preview run preview`，自动生成 `https://*-sokubuy-preview.tongyi.workers.dev/` 预览链接并回写至 PR 检查 `Workers Builds: sokubuy-preview`。

检查一次发布时，在 Worker 的 Builds 中将 Git 提交 SHA、构建结果与 Deployments／Previews 中生效的预览版本相互核对。正式 Worker 独立配置。
