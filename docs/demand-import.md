# StallRun 需求清单试行格式

> 当前云端导入以 `stallrun.demand-import.v2` 为准：结构见 `src/lib/cloud-demand-file.ts`，完整样本见 `public/fixtures/demand-import-v2/stallrun-demand-import-v2-test.json`。下方保留 v1 历史说明时，不要据此把 v1 的 rows 作为当前 v2 契约。

当前云端入口使用 `stallrun.demand-import.v2`。选定活动和活动日，在「当日购买清单」上传 UTF-8 JSON 或加载内置样本。v2 通过 `customers`、`booths`、`requests` 和可选的 `boothCustomerNotes` 分开记录客户、摊位、需求和备注。每条需求保留购买单位、单件预算和有序图片。内置样本含两个展厅和 18 条需求。

旧格式的 `booths[].boothImage` 和 `requests[].requestImage` 仍可导入。活动里将这两处的参考图片汇入对应摊位的品书图，并去除重复图片。任务管理里从商品栏上传的图片随各自的商品保存。

客户在摊位的订单备注可写入 `boothCustomerNotes[]`。用 `boothRef` 和 `customerRef` 关联需求，`note` 保存文字，`images` 接受最多 10 个含 HTTPS `url` 和可选 `alt` 的图片对象。有附图时可以省略文字。现场详情按客户分别显示这些附件。

摊位的 `day` 为从 `1` 开始的整数，按活动安排的日期顺序对应第几天。例如活动定在 11 月 13 日和 11 月 16 日时，`day: 2` 对应 11 月 16 日。需求和客户摊位备注通过 `boothRef` 归入相应活动日。同一会场、展厅、摊位编号可在不同日出现，分别使用独立 `boothRef`。`externalRequestId` 在同一活动及来源系统内仍须唯一。

```json
{
  "booths": [
    { "boothRef": "D1-EAST-A07a", "day": 1, "venueName": "東京ビッグサイト", "hallName": "東１２３", "boothCode": "A-07a" },
    { "boothRef": "D2-EAST-A07a", "day": 2, "venueName": "東京ビッグサイト", "hallName": "東１２３", "boothCode": "A-07a" }
  ]
}
```

单日活动的旧清单可省略日序。多日活动导入缺少日序的旧清单时，需要在页面明确选择使用当前活动日补齐。兼容上一版的 ISO 日期字段 `eventDay`，每个摊位只填其中一个字段。匹配和手动选择都限定在同一天的已发布地图。若预览后活动安排改变了日序对应的摊位，确认会要求重新预览。

以下保留 `stallrun.demand-import.v1` 的早期设计记录。

先用 StallRun 自己的 JSON 清单验证「摊位匹配、需求确认、共享待办」。主系统日后提供自己的文件或接口，由来源适配器把字段和身份转换成同一套需求。试行文件和浏览器示例的 `stallrun.demo-import.v1` 是各自独立的入口。[云端导入接口草案](../api/openapi.json)

## 文件样例

上传时在工作区选定团队与活动。以下两行的摊位号和展厅名相同，会场不同，因此会落到两个摊位。

```json
{
  "format": "stallrun.demand-import.v1",
  "sourceSystem": "trial-list",
  "currency": "JPY",
  "rows": [
    {
      "externalRequestId": "order-018/line-01",
      "venueName": "东会场",
      "hallName": "一号展厅",
      "boothCode": "A-07a",
      "itemName": "新刊 A（特典版）",
      "quantityRequested": 2,
      "maxUnitPriceMinor": 1500,
      "priority": "high"
    },
    {
      "externalRequestId": "order-019/line-02",
      "venueName": "西会场",
      "hallName": "一号展厅",
      "boothCode": "A-07a",
      "itemName": "亚克力立牌 B",
      "quantityRequested": 1,
      "maxUnitPriceMinor": null,
      "note": "请核对图案。"
    }
  ]
}
```

每份文件采用 UTF-8，最多 512 KiB，包含 1 至 200 行。`format`、`sourceSystem`、`currency` 和 `rows` 必填。`sourceSystem` 是固定的来源命名空间，最多 80 字。首版币种为 `JPY`。

| 每行字段 | 规则 |
| --- | --- |
| `externalRequestId` | 必填，来源系统内稳定的需求行编号，最多 200 字。试行清单可自编，重导时沿用原编号。一个订单含多件商品时，每个独立需求行有自己的编号。 |
| `venueName`、`hallName` | 选填，分别是来源中的会场和展厅名。省略时可在导入预览中指定整批默认地图，或逐行选择。 |
| `boothCode` | 必填，摊位号原文，最多 80 字。双格的 `a` 或 `b` 直接写在编号里。 |
| `itemName` | 必填，商品与必要的版本信息，最多 300 字。 |
| `quantityRequested` | 必填，1 至 1,000,000 的整数。每件指该行的购买单位，整套出售的商品可用「1 套」对应的商品名称和数量 1 表示。 |
| `maxUnitPriceMinor` | 必填。非负安全整数是每件的预算上限，1 单位等于 1 日元。`null` 表示未设预算，`0` 表示上限为零日元。 |
| `priority`、`note` | 选填。优先级为 `high`、`normal` 或 `low`，默认 `normal`。备注最多 2,000 字，默认空。 |

## 预览、匹配与确认

1. 团队与活动由当前工作区确定。会场、展厅和摊位在这场活动已发布的地图快照内查找。来源名称是匹配线索，可在预览中核对。默认地图只用于未指定位置的行。
2. 先定位唯一的发布地图，再按该地图的编号规则匹配完整摊位号。位置线索仍对应多张地图、指定位置不存在、编号找不到，或双格少了 `a`／`b` 时，标为待确认。管理者在预览中明确选择会场、展厅和摊位，系统保留源文件原文及最终绑定的活动摊位 ID。
3. 去重键为「团队、活动、`sourceSystem`、`externalRequestId`」。同一键、同一业务内容且绑定同一摊位的重导标为已导入。数量、预算、商品或摊位绑定发生变化时提示冲突，保留已导入需求。批次内的重复编号也需要核对。文件行号、文件名和商品名均无法充当稳定编号。
4. 预览只生成校验结果。确认时重新核对权限、预览版本与目标摊位，把所有通过的新需求和待办一起保存。存在待确认、无效或冲突行的批次留在预览。原文件缺少某一行不表示取消，需求更正与取消在后续另行定义。

## 主系统接入时的调整范围

| 可能的差异 | 处理位置 |
| --- | --- |
| Excel、CSV 或 API，字段名和必填项不同 | 来源适配器解析并转换。保留来源行以便核对。 |
| 主系统使用自己的活动、会场和展厅编号 | 在适配器中建立标识映射。活动仍由 StallRun 权限范围确定，摊位最终绑定到发布快照。 |
| 一笔订单含多件商品，或者同一商品有不同版本 | 适配器以独立可采购的需求行为粒度，采用稳定的来源行编号。商品改名或重排后保持同一身份。 |
| 上游允许改量、取消，或需要回传实际购买结果 | 两边共同定义修订号、取消状态和回执。对接前用脱敏样例核对同号摊位、重复导入、修订和回传。 |

真正需要双方尽早统一的是**需求行的身份、购买单位、预算含义和变更规则**。文件结构和字段名可以随适配器调整。来源身份不稳定会导致重复待办，单位或预算含义不一致会影响现场录入和结算，需要在真实数据接入前对齐。
