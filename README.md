# StallRun / スタラン

日本即売会现场购买协作系统。独立软件项目，优先服务手机竖屏、单手操作、多人协作与弱网现场。

## 当前交付：基础架构 v0.1

本仓库是可继续开发的底座：架构文档、数据库设计基线、规划中的 API 契约、已测试的纯 TypeScript 领域规则，以及本机规则演练工作台。**没有连接生产数据库、真实登录或多人同步服务。**

外部主系统是用户之后会提供的另一套软件。其数据格式、认证方式和接口尚未定义；当前仅预留版本化适配层，不与任何已有项目实际联动。

### 已实现

- 日本摊位号规范化、两种拼接方式、单格／双格单元与命中区域。
- 模板发布与活动地图独立冻结快照。
- 原始需求、追加现场记录、最终结算快照三层分离。
- 日元整数校验、异常原因、状态转换、幂等回执与版本冲突规则。
- 基础工作台与浏览器 IndexedDB 本机演练持久化。
- 独立的待发送队列存储适配器（不包含网络传输和服务器确认）。
- PostgreSQL 数据库基线、RLS/权限边界和规划中的 OpenAPI 契约。

### 尚未实现

正式登录和服务端鉴权、云端数据库实例、命令 API、真实多人任务领取、联网同步、PWA Service Worker、可视化地图编辑、外部系统适配、生产备份与监控。

## 启动

使用 Node.js 24（本轮验证版本 24.22.1）与 npm。版本由 package-lock.json 锁定。

```sh
npm ci
npm run dev
```

## 验证与构建

```sh
npm run typecheck
npm run test
npm run test:schema
npm run build
```

`test:schema` 使用 PGlite 执行 PostgreSQL 基线及数据库约束测试。它不能替代未来真实托管 PostgreSQL、Auth、Storage、Realtime 和多连接并发验证。

## 项目结构

| 目录 | 责任 |
| --- | --- |
| `src/domain/` | 不依赖 React、Supabase 或网络的核心业务规则 |
| `src/data/demo.ts` | 明确标记的本机示例数据 |
| `src/lib/demo-store.ts` | 本机演练数据的 IndexedDB 事务 |
| `src/lib/outbox.ts` | 将来同步操作的本地队列存储 |
| `src/components/` | 项目规则演练界面 |
| `database/` | PostgreSQL 结构基线及数据库设计约束 |
| `api/` | 规划中的版本化 API 契约；当前不存在在线端点 |
| `docs/` | 架构、数据库、阶段验收与来源说明 |
| `tests/` | 领域规则与数据约束验证 |

## 正式环境方向

- 前端：React + TypeScript + Vite；未来接入 PWA。
- 本机：IndexedDB / Dexie；将来保存活动快照和 outbox。
- 云端：独立 Supabase 项目，目标 PostgreSQL 17，东京区域；Auth / Storage / Realtime 作为基础服务。
- 写操作：可信服务端验证会员资格和角色，关键命令在数据库事务中执行。
- 数据权限：RLS + 显式 GRANT；客户端无权直接修改关键业务表。
- 同步：唯一操作 ID、期望版本、服务端幂等回执与按活动生成的可靠增量修订。
- 托管：当前采用 Sites 私有工作台；标准静态构建，可迁移到其他兼容托管。

`.env.example` 仅展示将来需要的前端公开配置。不得把 service-role、数据库密码或其他服务端密钥放入 VITE_ 环境变量。

## 文档

- [架构与业务规则](docs/architecture.md)
- [数据库基线说明](docs/database.md)
- [开发阶段与验收](docs/roadmap.md)
- [原始需求与覆盖范围](docs/source-notes.md)
- [本轮实现与验证状态](docs/implementation-status.md)
- [接口契约（规划）](api/openapi.json)

基础方案日期：2026-11-03（日本时间）。
