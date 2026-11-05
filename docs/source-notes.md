# StallRun 来源、覆盖范围与需求解释

来源资料核验日期：2026-11-03；项目状态核对：2026-11-05（日本时间）
用途：说明当前架构基于哪些用户资料，以及哪些内容仍是设计提案。

## 1. 用户需求来源

主文档：[即売会オーダーメイド](https://b.bbeday.cc/mw2tVN5AHXXzcs)。来源范围包括主页面及嵌套子页的正文、表格和代码内容。

已核验结构共有 **18 个页面，其中 17 个有正文，1 个为空页**。

| 层级 | 页面 | 读取情况 |
| --- | --- | --- |
| 主页面 | 即売会オーダーメイド | 正文可读，含初始需求及十三章说明 |
| 直接子页 | 场馆地图 | 正文可读，并继续检查下面十二页 |
| 直接子页 | 起点 | 正文十五章及末尾可读 |
| 直接子页 | 开始 | PRD 十四章、表格、数据模型和导出 JSON 可读 |
| 直接子页 | memo | 正文可读 |
| 场馆地图内 | 最终 | 空页，仅标题／返回；用户确认本来为空 |
| 场馆地图内 | 摊位格子配置框 | 正文可读 |
| 场馆地图内 | 摊位号前缀配置框 | 正文可读 |
| 场馆地图内 | 摊位实体 | 正文可读，并继续检查其子页 |
| 场馆地图内 | 摊位号前缀实体 | 正文可读 |
| 场馆地图内 | 摊位号后缀规则 | 正文可读 |
| 场馆地图内 | 摊位号拼接规则 | 正文可读 |
| 场馆地图内 | 地图底图层 | 正文仅为透明度相关条目 |
| 场馆地图内 | 坐标系统 | 正文可读 |
| 场馆地图内 | 数据模型推荐 | 正文可读 |
| 场馆地图内 | 版本管理 | 正文可读 |
| 场馆地图内 | MVP | 正文可读 |
| 摊位实体内 | 摊位分割类型 | 正文可读 |

正文的相关入口：

- [场馆地图](https://b.bbeday.cc/mw2tVN5AHXXzcs/b/FFE30BDA-C5AB-4A43-A745-08AAC3BDC627/%E5%9C%BA%E9%A6%86%E5%9C%B0%E5%9B%BE)
- [起点](https://b.bbeday.cc/mw2tVN5AHXXzcs/b/1D1716CB-A9BC-48D6-AB48-E2F66F007DBB/%E8%B5%B7%E7%82%B9)
- [开始](https://b.bbeday.cc/mw2tVN5AHXXzcs/b/4199A357-B7D9-4B92-9B9A-B0391CD5CAE3/%E5%BC%80%E5%A7%8B)
- [memo](https://b.bbeday.cc/mw2tVN5AHXXzcs/b/DA22A734-0FE3-4678-9570-D4918DB1C03F/memo)

“起点”包含十五章需求及末尾五条避免事项；“开始”包含完整数据模型、表格和结尾导出字段。正文里的外部 X／其他站点链接不计入上述 18 页需求文档。

## 2. 当前用户澄清优先于原稿推测

用户要求创建独立专案、先确立底层逻辑与开发环境，并明确现有主系统是另一套尚未提供的软件。当前工程因此独立命名为 StallRun，承接原稿中的现场跑摊场景，并为之后提供的主系统保留版本化适配接口。

初始交付建立了 Sites 项目和开发底座。现已部署独立 Supabase staging、邮箱账号入口和团队引导，回调配置已核验，完整真实账号流程仍待验收；当前状态以 [交付记录](implementation-status.md) 为准。主系统真实接口契约尚未提供。原稿中的日期、技术建议和示例字段均是来源文档内容，不代表当前实际运行状态。

后续用户要求以保存现场事实和最终差异对照为主：少买、超买、超预算允许保存，说明选填。该原则已进入本机演练，并作为 [开发执行计划](development-plan.md) 中云端购买流程的共同验收项。

本轮进一步明确实际单价选填：没有购买记录时带入现有预设参考价 `maxUnitPriceJpy`，已经明确保存为空的价格保持为空。正数量空价记录可保存，金额为 `null` 并显示待补价；零数量金额为 0。正式结算在待补价处理前不可确认。当前语义已用于本机 IndexedDB 流程，远端 Supabase v0.1.3 基线仍待后续适配。

现场手势采用底栏／列表左右划切换地图、待办与差异，地图区域继续拖动查看，详情顶部下滑收起；表单忽略手势，允许慢拖。这些新要求取代此前强制正数量填写价格及不带入预设价的当前政策，具体见 [现场交互设计](interaction-design.md)。

2026-11-05 用户进一步指定，后续一段时间继续参照本设计文档；第一个 Twitter 链接 [Tanchiky 的地图操作演示](https://x.com/tanchiky/status/1982052561575456855) 是界面操作方向参考。已重新阅读主页面并查看视频中可见的编号地图、浮动操作、标记与路线。具体采用范围见 [现场交互设计](interaction-design.md)。每步交付以用户可操作的结果 review，代码结构与验证由开发者负责。

## 3. 从原稿到本架构的关键整理

| 原始意图／提案 | 当前落实方式 | 原因与待实现边界 |
| --- | --- | --- |
| 手机竖屏优先、拥挤弱网现场 | 已有本机现场预览、任务列表、地图、底部详情与划动；PWA + 本地保存方向 | 当前购买仍保存在 IndexedDB，真实多人和弱网同步待实现 |
| 地图格子有 a／b 等分割 | BoothCell 与 BoothUnit 分离，活动使用不可变快照 | 防止订单匹配到视觉格子而非真实售卖单位 |
| 同一前缀多种拼接规则 | 规则跟随模板版本，保留原文与组件 | 不以粗暴大小写／假名折叠误合并摊位 |
| 多人合作、避免重复处理 | 在线原子领取、服务端版本检查、幂等回执 | 离线和现实付款仍需要明确操作流程 |
| 同一摊位多条购买需求 | 需求行级任务、同摊位聚合展示；P0 补充服务端事务内批量分配／领取 | 聚合不改变需求身份，当前没有整摊位排他锁 |
| 原需求、现场录入、最终确认 | 三层事实分离；冻结结算只通过新版本更正 | 让差异和导出可回溯 |
| 未开始、排队中、缺货、价格异常混在一列 | 拆成执行、结果、异常、结算四个维度 | 多种事实可以同时成立 |
| “最后写入并提示冲突” | 冲突命令不静默覆盖，保留双方输入并裁决 | 购买数量和负责人不适合自动最后写入胜出 |
| 离线地图放在 P2 | 基础任务／地图读取和本地记录前移至 P0 | 弱网是首版核心使用条件；高级离线包可延后 |
| 技术建议中以 200 格作为绘制分界 | 使用真实地图与设备性能数据选择渲染方式 | 该数值不是经验证的通用性能结论 |
| React / React Native 二选一 | 先标准 React + Vite PWA | 先共享网页交付；原生应用另行评估 |
| 同主系统导入／导出 | 定义 StallRun 内部 v1 契约和 adapter 边界 | 目前不知道主系统的真实字段和状态语义 |

“开始”页给出的系统代号 StallRun / スタラン、BoothCell / BoothUnit / EventMapInstance 快照思路、P0／P1／P2 功能分组是本轮命名和模型的直接来源。取舍是当前架构判断，不表示原稿每一项已经被实施。

## 4. 本轮技术资料核验

以下为官方或维护方资料。检索用于验证技术约束，不提供价格承诺或生产可用性保证；正式实现时仍应对照锁定版本和部署环境复核。

| 官方资料 | 支持的事实／设计依据 |
| --- | --- |
| [Supabase RLS](https://supabase.com/docs/guides/database/postgres/row-level-security) | 行权限、JWT 元数据的授权边界、旧 JWT 不保证权限资料即时更新 |
| [Supabase Securing your API](https://supabase.com/docs/guides/api/securing-your-api) | GRANT 与 RLS 分层、对象暴露和默认执行权限需要显式控制 |
| [新表 Data API 暴露规则变更](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically) | 2026-04-28 公告；新表不再自动授权，公告给出 2026-10-30 应用于既有项目的安排 |
| [Supabase Storage Access Control](https://supabase.com/docs/guides/storage/security/access-control) | Storage 策略和覆盖文件需要的权限 |
| [Supabase Postgres Changes](https://supabase.com/docs/guides/realtime/postgres-changes) | 数据库变更订阅、按订阅者授权的开销；本项目将其作为同步提示 |
| [Supabase JWT](https://supabase.com/docs/guides/auth/jwts) | 身份令牌与服务端验证边界 |
| [PostgreSQL 17 显式锁](https://www.postgresql.org/docs/17/explicit-locking.html) | 行锁持有、冲突等待、固定锁顺序与死锁处理 |
| [PostgreSQL 17 Sequence](https://www.postgresql.org/docs/17/functions-sequence.html) | 取号原子性不等于事务提交顺序；回滚不回收普通序号 |
| [PostgreSQL 17 事务隔离](https://www.postgresql.org/docs/17/transaction-iso.html) | 一致快照与并发事务的隔离条件 |
| [Dexie.transaction](https://dexie.org/docs/Dexie/Dexie.transaction()) | IndexedDB 事务完成／中止及事务内等待非数据库异步操作的风险 |
| [MDN 浏览器存储与清理](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria) | IndexedDB 配额、来源隔离、持久存储申请及清理边界 |
| [web.dev Service workers](https://web.dev/learn/pwa/service-workers) | 初次加载、生命周期和不能依赖内存持久保存 |
| [Unicode UAX #15](https://www.unicode.org/reports/tr15/) | Unicode 规范化形式；NFKC 与业务编号等价关系需分别定义 |

## 5. 项目事实与尚未证明的事项

独立 Sites 项目 ID 为 appgprj_6ae95b50c78c81918487fd5219f83c93，站点为 https://stallrun.itsuchabeautifulday.chatgpt.site/。源码由该项目的仓库管理；当前应用为 v0.1.7、云端 v0.1.3 加独立工作区与成员协作增量，发布结果以交付记录为准。用户确认保存成功自动收起与工作区首个切片可用后，推进活动名册、单次邀请及活动角色管理。自定义域名 `s.bbeday.cc` 已绑定、等待用户配置 Cloudflare DNS；Supabase 已保存核验 `https://s.bbeday.cc/` 回调，域名步骤见 [域名配置](domain-setup.md)。独立 staging 已部署，production、真实账号完整验收、云端购买同步、真实活动测试和主系统自动对接尚未完成。

架构文件中的 ER、流程、协议和权限表为实现目标；本地领域演练与 SQL 校验的实际覆盖范围以源文件及测试记录为准。SQL 将团队 owner／admin／member 与活动 lead／runner／viewer 分层，本地 leader／runner 仅为模拟角色。不能用演示 actor 的角色验证代替服务端授权，也不能用单进程本地 revision 代替生产环境可靠同步日志。

当前本地结算支持草稿、完整性与过期校验、最终冻结；待补价可保存在草稿，补齐前不可确认，冻结后拒绝改写和再建草稿。更正结算、正式导出协议和真实回传仍待实现。当前地图演练支持矩形单格及左右／上下双格，斜向分割和旋转命中也仍属后续范围。
