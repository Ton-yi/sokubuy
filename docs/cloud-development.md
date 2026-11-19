# 从 GitHub 恢复开发环境

即売会オーダーメイド（ソクバイ）的独立源码仓库为 [Ton-yi/sokubuy](https://github.com/Ton-yi/sokubuy)。当前开发进度见[开发接续](handoff.md)，每版变化见[版本简记](release-log.md)。[托管迁移记录](hosting-migration.md)列出 Cloudflare 预览、正式域名的实际状态和回切方法。

## 首次检出

使用对私有仓库有读取权限的 GitHub 账户。在存放源码的位置执行以下命令。

```sh
git clone https://github.com/Ton-yi/sokubuy.git
cd sokubuy
git fetch origin --tags
git rev-parse sites-baseline-v0.1.106^{commit}
git status --short --branch
```

迁出前基线应为 `b7a4c23be6d55445beb542f2ed57f0f3d93aa13f`，对应应用 v0.1.106 和 Sites 发布 112。后续开发提交可在此基线上增加。要查看当时的完整工作树，可以从同一检出执行 `git worktree add --detach ../sokubuy-baseline sites-baseline-v0.1.106`。旧 v0.1.30 和 v0.1.31 恢复包保留早期历史。

## 安装、启动和检查

安装 Git 和 Node 24（版本系列记录在 `.nvmrc`），在仓库根目录执行以下命令。

```sh
node --version
npm run dev:setup
npm run dev
```

`dev:setup` 核对锁文件，缺少依赖时执行 `npm ci`，随后运行环境检查、TypeScript、领域和数据库回归、前端构建。它只写本机依赖及构建输出。开发服务在终端打印访问地址，通常是 `http://localhost:5173/`。停止服务按 Ctrl+C。

| 用途 | 命令 |
| --- | --- |
| 查看当前 Node、npm、Git 提交和生效的 Supabase 项目标识 | `npm run dev:doctor` |
| 本机全套回归与构建 | `npm run dev:verify` |
| 共享活动的开发界面 | `npm run dev` |
| 仅使用浏览器数据的现场演练 | `npm run dev:rehearsal` 后打开终端所示地址的 `/#field` |
| 构建并检查发布产物 | `npm run build` 后运行 `npm run preview` |

## 浏览器连接哪个数据库

`dev` 与 `build` 均使用 Vite 的 `staging` 模式。仓库内的 `.env.staging` 配有共享实例 `stallrun-staging`（东京，`muatxhjhpynhkpogkbog`）的公开 URL 与 publishable key。电脑上的开发服务和独立域名的预览都可读写当前账号有权使用的真实数据。共享实例的业务验收使用独立测试账号和明确标识的测试团队、活动。

要改用自己准备好的测试 Supabase 项目，把 `.env.example` 复制为 `.env.staging.local`，填入该项目的 URL 与 publishable key。重启开发服务或重新构建，并通过 `npm run dev:doctor` 核对实际项目标识。发布环境若设置了同名环境变量，Vite 会优先使用那些值。所有 `VITE_*` 值会进入浏览器，数据库密码、service-role、OAuth 客户端密钥和 VAPID 私钥只放服务端的秘密管理位置。

`dev:rehearsal` 使用独立的 Vite 模式，从内置数据开始。该模式在检测到 Supabase URL 或 key 时会停止并提示检查本地环境。演练记录保存在浏览器。全套领域与 PGlite 检查同样可在本机执行，托管身份、图片、实时同步和推送另按迁移记录验收。

## 发布与回滚

从 GitHub 的开发分支提交改动，核对锁文件和测试结果后合并。Cloudflare 构建命令为 `npm run build`，静态产物位于 `dist/`。发布时记录 Git 完整提交、Cloudflare 部署版本、域名与实际验证结果。域名切换前在独立预览检查登录回跳、两名成员的业务读写与实时同步、图片、推送和手机 PWA 更新。[托管迁移记录](hosting-migration.md)

回滚前端时，在当前承载该域名的平台恢复上一份通过验收的部署；如需修复主分支，用新提交撤销有问题的修改，再走正常流程。基线标签可用于重新构建迁出前的 UI。前端回滚与数据库迁移独立，已有实例只接受审查过的兼容增量。用户浏览器中的草稿和待同步队列随来源保存，私有图片、用户账号和数据库备份由 Supabase 管理。
