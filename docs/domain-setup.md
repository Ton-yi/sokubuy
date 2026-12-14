# 域名配置与 `skby.app` 切换计划

## 一、`skby.app` 域名切换计划（v0.5.0 收尾后、正式发版前执行）

已于 2026-12-09 通过 Cloudflare Registrar 购入新域名 `skby.app`（Cloudflare NS：`piotr.ns.cloudflare.com`、`anastasia.ns.cloudflare.com`）。本切换排定在 **v0.5.0 全部功能收尾合并完成后、v0.5.0 正式封版升版之前** 执行。

### 1. 目标域名角色

| 域名 | 指向目标 | 角色与过渡策略 |
| --- | --- | --- |
| `https://skby.app/` | Cloudflare Worker `sokubuy`（`77ef79b3799b4a1d968c1257133ad3c5`） | 新正式入口。 |
| `https://www.skby.app/` | Cloudflare Redirect Rule（301） | 规范化跳转至 `https://skby.app/${1}`（保留路径与查询参数）。 |
| `https://preview.skby.app/` | Cloudflare Worker `sokubuy-preview` | 新独立共享预览（PR 分支预览继续使用 `https://*-sokubuy-preview.tongyi.workers.dev/`）。 |
| `https://s.bbeday.cc/` | Cloudflare Worker `sokubuy`（过渡期） | **切域初期保留绑定双域并行**，保障已发出的 `#portal=`／`#intake=`／`#join=` 链接与本机待同步草稿不断档；待在途活动结束后再转为 301 跳转或退场。 |

### 2. 阶段一：发版前即可提前完成的零风险预备（不影响现网 `s.bbeday.cc`）

1. **Cloudflare `skby.app` 区域基础设定**
   - **SSL/TLS**：加密模式设为 `Full (strict)`，开启 `Always Use HTTPS`（`.app` 属于 HSTS Preload 强制 HTTPS 后缀）。
   - **`www` 跳转**：添加一条开启代理（橙云）的占位记录（如 `AAAA www -> 100::`），在 Rules → Redirect Rules 新增规则将 `https://www.skby.app/*` 301 跳转至 `https://skby.app/${1}` 并保留查询字符串。
   - **品牌邮箱（可选）**：开启免费 Cloudflare Email Routing（例如 `support@skby.app` 转发至常用邮箱），供 Google OAuth 联系信息、对外客服或后续通知使用；不发信时保持默认防伪造记录。
   - **预览子域试跑（推荐）**：可在 `sokubuy-preview` Worker 的 Custom Domains 提前绑定 `preview.skby.app`（与 `sokubuy-preview.bbeday.cc` 并存），先行验收新域证书、登录与跨域图片读写。
2. **Supabase Auth 允许列表预热**（项目 `muatxhjhpynhkpogkbog`）
   - 在 `Authentication → URL Configuration → Redirect URLs` **追加** `https://skby.app/` 与 `https://preview.skby.app/`，保留既有 `https://s.bbeday.cc/` 与 `https://*-sokubuy-preview.tongyi.workers.dev/`。
   - **暂不改动**默认 `Site URL`（维持 `https://s.bbeday.cc/`，留待正式切域时再切换）。
3. **Google OAuth 预热**（Google Auth Platform）
   - 在既有 Web OAuth 客户端的「授权 JavaScript 来源」**追加** `https://skby.app` 与 `https://preview.skby.app`（保留 `https://s.bbeday.cc`）。
   - 「授权重定向 URI」保持 `https://muatxhjhpynhkpogkbog.supabase.co/auth/v1/callback` 不变。
4. **AWS S3 CORS 与 CloudFront 响应头预热**（详见 [外部媒体存储设定](media-s3-setup.md)）
   - 在 S3 Bucket CORS 的 `AllowedOrigins` **追加** `"https://skby.app"` 与 `"https://preview.skby.app"`（保留既有来源及其他应用规则）。
   - 在 CloudFront `sokubuy/*` 专用 Response headers policy 的 `Access-Control-Allow-Origin` **追加** `https://skby.app` 与 `https://preview.skby.app`，确保新域下的图片直传、签名读取、品书暗房裁切、头像 1:1 裁切与长图导出不被 CORS 拦截。

### 3. 阶段二：v0.5.0 收尾后、发版前的正式切域步骤

1. **提交切域 PR（代码、测试与文档同步更新）**
   - `src/lib/access-passphrase-ux.ts`：`DEFAULT_SITE_URL` 更新为 `https://skby.app/`。
   - `src/lib/cloud-demand-file.ts`：`fixtureAssetOrigin` 更新为 `https://skby.app`。
   - `supabase/functions/stallrun-field-push/index.ts`：Web Push `vapidDetails.subject` 更新为 `https://skby.app/`（或 `mailto:`）。
   - 同步更新 `AGENTS.md`、`docs/hosting-migration.md`、`docs/environment.md`、`docs/media-s3-setup.md`、`docs/handoff.md` 及对应测试中的入口示例（历史基线与 2026-11-20 迁出记录原样保留）。
2. **线上绑定与切换**
   - 确认所有成员在 `https://s.bbeday.cc/` 上没有未同步的本机草稿或待发送队列。
   - 合入切域 PR 并确认 `sokubuy` Worker 构建部署完成。
   - 在 Cloudflare 正式 Worker `sokubuy` 添加 Custom Domain `skby.app`（暂保留 `s.bbeday.cc` 并行），核对边缘证书状态为 `active`。
   - 重新部署推送 Edge Function：`npx supabase functions deploy stallrun-field-push --project-ref muatxhjhpynhkpogkbog --no-verify-jwt`。
   - 在 Supabase Auth 将默认 `Site URL` 更新为 `https://skby.app/`。
   - 如需访问统计，在 Cloudflare Web Analytics 新增 `skby.app`。

### 4. 阶段三：切域验收、旧域退场与回滚

- **上线前验收清单**
  - `GET https://skby.app/` 返回 `200`、TLS 证书有效、`https://www.skby.app/` 301 跳转正常；`manifest.webmanifest` 与 `sw.js` 正常加载。
  - 在 `https://skby.app/` 实测邮箱登录／确认链接与 Google OAuth 回跳；核对未带 `redirect_to` 的 `/auth/v1/verify` 回跳至 `https://skby.app/`。
  - 在 `https://skby.app/` 实测 S3 直传图片、CloudFront 签名读取、品书 AI 裁切、头像 1:1 裁切与对照长图导出，确认无 CORS 错误。
  - 新生成的客户免登录分享链接（`#portal=`、`#intake=`）与活动邀请（`#join=`）前缀为 `https://skby.app/`；并行期内旧域既有分享链接仍可打开。
  - 手机端从 `https://skby.app/` 重新安装 PWA 并重新订阅 Web Push，验证锁屏通知与点开跳转。
- **同源隔离提示**：切换域名后，`https://skby.app` 与 `https://s.bbeday.cc` 属于不同浏览器源，登录会话、本机 IndexedDB 草稿／演练数据与推送订阅不会自动迁移，用户需在新域重新登录并重订通知。
- **旧域退场**：待既有活动与旧分享链接生命周期结束后，再解除 `sokubuy` 上的 `s.bbeday.cc` Custom Domain，改为 `s.bbeday.cc/*` → `https://skby.app/${1}` 301 跳转。
- **快速回滚**：并行期内若新域出现配置异常，只需将 Supabase Auth 默认 `Site URL` 改回 `https://s.bbeday.cc/`，旧入口仍保持完整可用。

---

## 二、现行 `s.bbeday.cc` 历史配置（2026-11-05 记录）

2026-11-05 已核对 `s.bbeday.cc` 的 CNAME、站点验证 TXT 和有效 HTTPS 证书。域名最初绑定到原 Sites 站点，后于 2026-11-20 切换至 Cloudflare Worker `sokubuy`（详见 [托管迁移记录](hosting-migration.md)）。

在 Cloudflare 的 `bbeday.cc` 区域添加以下记录。名称栏使用表内相对名称；如有同名冲突记录，先核对其现有用途。

| 类型 | 名称 | 内容 |
| --- | --- | --- |
| CNAME | s | custom-domains.chatgpt.site. |
| TXT | _openai-site-verification.s | openai-site-verification=APtHD-lh-AhobUBa6-azQGguHNmBEsvBdQV-DledPcQ |
| TXT | _cf-custom-hostname.s | c2fc88a5-d12e-4c66-bdf1-208f06276dd1 |

CNAME 先设为 DNS only（灰云），TTL 可使用自动；TXT 不设置代理。记录来源为站点域名绑定接口，不使用猜测 IP 或其他项目的验证值。当前不需要为这个子域名配置 A 记录。

发布后刷新域名状态，核对 hostname 和 SSL 均 active，再从未登录的浏览器检查新域名的登录页、邀请链接与安装入口。

Supabase 回调允许列表包含 `https://s.bbeday.cc/` 和原站点地址。邮箱验证与 Google 登录按访问来源生成返回地址。活动成员资格由 StallRun 账号和活动邀请管理。

本机演练记录与登录会话按浏览器来源隔离：旧地址、预览地址与新域名各自保存，切换域名不会自动迁移 IndexedDB 记录。云端团队／活动由登录账号读取；购买演练目前仍仅保存在本机。

参考：[Cloudflare DNS 代理状态](https://developers.cloudflare.com/dns/proxy-status/)。
