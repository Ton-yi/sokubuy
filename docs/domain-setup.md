# 域名配置与 `skby.app` 双域并行上线

## 一、`skby.app` 正式切域与双域并行（2026-12-24 执行）

2026-12-09 通过 Cloudflare Registrar 购入新域名 `skby.app`（Zone ID `72f94eee73f831f92930464073e81a0d`，Cloudflare NS：`piotr.ns.cloudflare.com`、`anastasia.ns.cloudflare.com`），并于 **2026-12-24（v0.7.0 Wave C1）** 完成正式 Worker 绑定与代码切域，过渡期维持 `https://skby.app/` 与 `https://s.bbeday.cc/` 双域并行。

### 1. 域名角色与当前状态

| 域名 | 指向目标 | 角色与过渡策略 |
| --- | --- | --- |
| `https://skby.app/` | Cloudflare Worker `sokubuy`（`77ef79b3799b4a1d968c1257133ad3c5`，Custom Domain `6a08377ef246daff255827d65c42bd569db1ea2d`） | 主正式入口（SSL/TLS `Full (strict)`，`Always Use HTTPS = on`）。 |
| `https://www.skby.app/` | Cloudflare Redirect Rule（301） | 规范化跳转至 `https://skby.app/${1}`（保留路径与查询参数）。 |
| `https://preview.skby.app/` | Cloudflare Worker `sokubuy-preview`（Custom Domain `de7ff838278a9acdcf1dfd0d7fc0048560e07368`） | 独立共享预览（PR 分支预览继续使用 `https://*-sokubuy-preview.tongyi.workers.dev/`）。 |
| `https://s.bbeday.cc/` | Cloudflare Worker `sokubuy`（Custom Domain `4db8db95d2c35bebff93e46f169eddab3f60ca99`） | **过渡期保留绑定双域并行**，保障已发出的 `#portal=`／`#intake=`／`#join=` 链接与本机待同步草稿不断档；待在途活动结束后再转为 301 跳转或退场。 |

### 2. 已落地的线上与代码配置

1. **Cloudflare `skby.app` 区域与 Worker 绑定**
   - `skby.app` SSL/TLS 加密模式已设为 `strict`、`Always Use HTTPS` 为 `on`，边缘证书 `91707549-2013-457f-924f-43b4bf25d449` 状态为 `active`。
   - `www.skby.app/*` 301 规范化跳转至 `https://skby.app/${1}` 与 `preview.skby.app`（`sokubuy-preview`）均已生效。
   - 正式 Worker `sokubuy`（`production` 环境）已新增 Custom Domain `skby.app` 并保留既有 `s.bbeday.cc`。
2. **代码默认入口与推送 VAPID**
   - `src/lib/access-passphrase-ux.ts`：`DEFAULT_SITE_URL` 更新为 `https://skby.app/`。
   - `src/lib/cloud-demand-file.ts`：`fixtureAssetOrigin` 更新为 `https://skby.app`。
   - `supabase/functions/stallrun-field-push/index.ts`：Web Push `vapidDetails.subject` 更新为 `https://skby.app/`，并已重新部署至 `muatxhjhpynhkpogkbog`。
3. **外部控制台对齐核对项**
   - **Supabase Auth**（项目 `muatxhjhpynhkpogkbog`）：`Redirect URLs` 已允许 `https://skby.app/`、`https://preview.skby.app/` 与既有 `https://s.bbeday.cc/`；切域后如需让未带 `redirect_to` 的邮件链接默认回到新域，可在控制台将默认 `Site URL` 切至 `https://skby.app/`。
   - **Google OAuth**：在既有 Web OAuth 客户端的「授权 JavaScript 来源」确认包含 `https://skby.app` 与 `https://preview.skby.app`（保留 `https://s.bbeday.cc`），「授权重定向 URI」保持 `https://muatxhjhpynhkpogkbog.supabase.co/auth/v1/callback` 不变。
   - **AWS S3 CORS 与 CloudFront 响应头**（详见 [外部媒体存储设定](media-s3-setup.md)）：确认 S3 `AllowedOrigins` 与 CloudFront `sokubuy/*` Response headers policy 均包含 `https://skby.app` 与 `https://preview.skby.app`，避免图片直传、签名读取与画布裁切／长图导出被 CORS 拦截。

### 3. 切域验收、旧域退场与回滚

- **同源隔离提示**：`https://skby.app` 与 `https://s.bbeday.cc` 属于不同浏览器源，登录会话、本机 IndexedDB 草稿／演练数据与推送订阅不会自动迁移，用户需在新域重新登录并重订通知。
- **旧域退场**：待既有活动与旧分享链接生命周期结束后，再解除 `sokubuy` 上的 `s.bbeday.cc` Custom Domain，改为 `s.bbeday.cc/*` → `https://skby.app/${1}` 301 跳转。
- **快速回滚**：并行期内若新域出现外部控制台配置异常，旧入口 `https://s.bbeday.cc/` 始终保持完整可用，只需保持／切回 Supabase Auth 默认 `Site URL` 即可。

---

## 二、`s.bbeday.cc` 历史配置与回退参考（2026-11-05 记录，仅作历史与回退用，勿在现行 Worker 绑定上重加旧 CNAME）

2026-11-05 已核对 `s.bbeday.cc` 的 CNAME、站点验证 TXT 和有效 HTTPS 证书。域名最初绑定到原 Sites 站点，后于 2026-11-20 切换至 Cloudflare Worker `sokubuy`（详见 [托管迁移记录](hosting-migration.md)）。以下记录表仅保留作历史与极端回滚参考：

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
