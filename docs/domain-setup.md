# s.bbeday.cc 域名配置

核对日期：2026-11-05。已将 `s.bbeday.cc` 绑定现有 StallRun 站点；当前域名状态 pending，证书 pending_validation，等待用户配置 Cloudflare DNS。本轮未修改 Cloudflare。

在 Cloudflare 的 `bbeday.cc` 区域添加以下记录。名称栏使用表内相对名称；如有同名冲突记录，先核对其现有用途。

| 类型 | 名称 | 内容 |
| --- | --- | --- |
| CNAME | s | custom-domains.chatgpt.site. |
| TXT | _openai-site-verification.s | openai-site-verification=APtHD-lh-AhobUBa6-azQGguHNmBEsvBdQV-DledPcQ |
| TXT | _cf-custom-hostname.s | c2fc88a5-d12e-4c66-bdf1-208f06276dd1 |

CNAME 先设为 DNS only（灰云），TTL 可使用自动；TXT 不设置代理。记录来源为站点域名绑定接口，不使用猜测 IP 或其他项目的验证值。当前不需要为这个子域名配置 A 记录。

DNS 生效后刷新域名验证状态，核对 hostname 和 SSL 均 active，再用新域名检查 HTTPS、现场入口和账号流程。绑定成功与证书生效是两个步骤，当前不能视为新地址已经可用。

Supabase 已允许 `https://s.bbeday.cc/` 作为邮箱确认回调，并保留原站点地址；Site URL 仍为原地址。当前前端按访问来源生成确认返回地址。站点仍保持原有私有访问范围。

本机演练记录与登录会话按浏览器来源隔离：旧地址、预览地址与新域名各自保存，切换域名不会自动迁移 IndexedDB 记录。云端团队／活动由登录账号读取；购买演练目前仍仅保存在本机。

参考：[Cloudflare DNS 代理状态](https://developers.cloudflare.com/dns/proxy-status/)。
