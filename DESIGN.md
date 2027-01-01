# 即売会オーダーメイド（ソクバイ / `sokubuy`）設計規範與令牌契約（`DESIGN.md`）

本文件為 `sokubuy` 前端視覺與互動之單一權威契約。凡開發、重構或審查任何頁面與元件，**動手前必先讀取本檔**，直接使用既定語義令牌與共用原語，禁止盲掃整份歷史 `.css` 或自創孤立色值／圓角。

---

## 1. 產品定位與四大設計體系融合選型

- **產品定位**：同人即賣會跑攤採購、團隊多展廳即時協作、免登入客戶招單／自主管理（`#p/` · `#i/` · `#portal=` · `#intake=`）與展後對帳結算系統。
- **選用範式**：**Archetype C · 雙場景自適應混合體系（Dual-Scene Adaptive System）**
  - **桌面工作區與台帳對照（`data-ui-scene="crisp"` · 清透精密 Crisp Glass）**：融合 **Microsoft Fluent 2**（`4px` 嚴謹間距節奏、`1px` 結構細線與頂部微高光層次、清晰鍵盤焦點環）與 **IBM Carbon**（高密度多欄對照台帳、等寬對齊數字、複合多選篩選列），輔以克制的毛玻璃頂欄與側欄。
  - **手機跑攤現場與觸屏抽屜（`data-ui-scene="expressive"` · 表現柔塑 Expressive Soft）**：融合 **Apple HIG**（單手大拇指熱區、60fps 三檔跟手底部抽屜、iOS 邊緣手勢與軟鍵盤避讓）與 **Google Material Design 3**（無邊框 OKLCH 色調容器層級、膠囊主行動鈕、高辨識度觸控回饋）。
- **技術底座**：React 19 + Tailwind CSS v4（`@theme inline` 動態綁定）+ `@base-ui/react` 無頭無障礙原語 + OKLCH 原生 CSS 變數（[tokens.css](./src/styles/tokens.css)、[ui-foundation.css](./src/styles/ui-foundation.css)、[appearance.ts](./src/lib/appearance.ts)）。
- **根節點狀態屬性**（由 `appearance.ts` 同步至 `<html>`，偏好存於 `sokubuy.appearance.v1`）：
  - `data-ui-theme`: `'pine'`（預設松綠）| `'sky'`（晴空藍）| `'terracotta'`（暖陶）| `'indigo'`（靛藍）
  - `data-ui-resolved-mode`: `'light'` | `'dark'`（支援 `system` 自動跟隨）
  - `data-ui-scene`: `'crisp'`（管理／對照／客戶入口預設）| `'expressive'`（`#field`／`#fixture` 預設，亦可於局部容器覆寫）

---

## 2. 字體排印與數字對齊鐵律

- **中日英混排無襯線字族（`--ui-font-sans` / `font-ui-sans`）**：
  `'Inter', 'Noto Sans JP', 'Noto Sans TC', 'Noto Sans SC', -apple-system, BlinkMacSystemFont, 'Hiragino Sans', 'Yu Gothic UI', 'Microsoft JhengHei', sans-serif`
- **等寬代碼與短碼字族（`--ui-font-mono` / `font-ui-mono`）**：
  `'JetBrains Mono', ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace`
- **字級與行高基準**：
  - 頁面主標題 `20–24px`（`font-weight: 600`，`letter-spacing: -0.035em`）；區塊／抽屜標題 `15–17px`（`600`）；正文與表單 `14px`；緊湊表頭／輔助標籤 `12–13px`（`500`）；徽章微字 `11px`（嚴禁小於 `11px`）。
  - `[data-ui-root]` 內操作型段落預設行高 `1.5`，長文說明／公告 Markdown 區塊行高 `1.65–1.85`。
- **數字等寬鐵律（`.ui-num` / `.ui-mono`）**：凡涉及**日元金額、實購／需求數量、攤位編號（含漢字／韓文前綴與 `01/02` 連號）、時間戳、配額與統計徽章**，一律套用 `font-variant-numeric: tabular-nums lining-nums`，確保列表上下滾動與步進加減時位數絕不抖動。

---

## 3. OKLCH 色彩與色調表面階層（Light & Dark）

所有新元件一律透過 `--ui-*` 變數或對應 Tailwind v4 語義類（見 [ui-foundation.css](./src/styles/ui-foundation.css)）取色，禁止硬寫 `#fff`／`#000`／固定灰階：

| 語義角色 | CSS 變數 | Tailwind v4 語義類 | 用途規範 |
| :--- | :--- | :--- | :--- |
| **底層畫布** | `--ui-canvas` | `bg-canvas` | 頁面最底層背景（隨四大主題色帶微暖／微冷和紙底調，同步 `meta[name="theme-color"]`） |
| **五階色調表面** | `--ui-surface-lowest` → `--ui-surface-highest` | `bg-surface-lowest` .. `bg-surface-highest` | 卡片底（`lowest`/`low`）、次級容器與分段槽（`base`/`high`）、按下或高對比槽（`highest`） |
| **毛玻璃浮層** | `--ui-surface-glass` / `--ui-surface-glass-strong` | `bg-surface-glass` / `bg-surface-glass-strong` | `crisp` 頂欄、側欄與桌面抽屜半透明背景；遮罩統一用 `--ui-scrim`（`bg-scrim`） |
| **四階墨色文字** | `--ui-ink` / `-secondary` / `-muted` / `-subtle` | `text-ink` / `-secondary` / `-muted` / `-subtle` | 主文字、次要標籤、佔位與輔助說明、弱化禁用提示 |
| **三階結構邊線** | `--ui-border-hairline` / `-subtle` / `-strong` | `border-hairline` / `border-subtle` / `border-strong` | 表格內部分隔細線、標準卡片與輸入框邊框、Hover／強調邊界 |
| **主題強調色** | `--ui-accent` / `-hover` / `-fg` / `-soft*` / `-ring` | `bg-accent`, `text-accent-fg`, `bg-accent-soft`, `ring-accent-ring` | 每個視圖主行動鈕（Primary CTA）限 1 處高飽和 `bg-accent`，次級選中態優先用 `bg-accent-soft` |
| **四態語義狀態** | `--ui-ok-*` / `--ui-warn-*` / `--ui-danger-*` / `--ui-info-*` | `bg-ok-bg text-ok-fg border-ok-border`（餘類推） | 已購／結清（`ok`）、待分配／滯後／截單提醒（`warn`）、刪除／衝突／錯誤（`danger`）、資訊提示（`info`） |

- **固定色彩特例（不受深色模式與主題色影響）**：**展廳地圖畫布與底圖預覽板**固定使用中性白紙板襯底，確保切換深色模式或主題色時，仍能忠實辨認原印刷底圖與攤位標記顏色。

---

## 4. 間距、尺寸、雙場景幾何（`crisp` vs `expressive`）與動效

- **間距網格**：以 `4px` 為基準步進（`4 / 8 / 12 / 16 / 20 / 24 / 32px`）；桌面側欄展開 `260px`（收起 `74px`），桌面頂欄高 `60px`。
- **互動元件高度與觸控熱區**：
  - `Button`（[src/ui/Button.tsx](./src/ui/Button.tsx)）：`sm = 32px (h-8)`、`md = 36px (h-9)`、`lg = 44px (h-11)`、`icon = 36×36px (size-9)`。
  - 標準表單 `input` / `select`：`44px` 高（防止 iOS Safari 聚焦自動放大需維持有效字級 `>= 16px` 或受控視口策略）。
  - 手機現場（`#field`）與底部抽屜主要操作熱區不得小於 **`44 × 44px`**，次要行內圖示鈕不得小於 **`36 × 36px`**。
- **雙場景幾何自動切換表**（無須寫兩套元件，綁定以下令牌即可自動適配）：

| 幾何／質感屬性 | `crisp`（桌面管理／對照預設） | `expressive`（手機跑攤 `#field` 預設） |
| :--- | :--- | :--- |
| **圓角階梯（`xs / sm / md / lg / xl`）** | `6px / 8px / 11px / 14px / 18px` | `10px / 14px / 18px / 24px / 28px` |
| **膠囊／主按鈕／底部抽屜圓角** | `pill: 10px` · `cta: 11px` · `sheet: 20px` | `pill: 999px` · `cta: 999px` · `sheet: 30px` |
| **卡片邊框與陰影（`.ui-card`）** | `1px solid var(--ui-border-subtle)` ＋ 頂部高光與雙層微陰影 | `0px` 無邊框色調容器（`--ui-surface-low`），靠明度差區分層級 |
| **密度內距（`--ui-density-pad-y / -x`）** | `11px / 14px` | `15px / 18px` |
| **按壓縮放（`--ui-press-scale`）** | `0.982` | `0.972` |

- **動效曲線與時長**：彈簧展開 `--ui-ease-spring: cubic-bezier(0.22, 1, 0.36, 1)`；俐落回饋 `--ui-ease-snappy: cubic-bezier(0.2, 0.8, 0.2, 1)`；時長 `--ui-dur-fast: 140ms`、`--ui-dur-base: 210ms`、`--ui-dur-slow: 300ms`。抽屜跟手拖動一律只合成 `transform`／`opacity`（GPU 60fps），禁對 `height`/`top` 做逐幀動畫。

---

## 5. 響應式斷點與三端自適應殼層

| 視口分級 | 斷點範圍 | 標準驗收視口 | 殼層與佈局行為規範 |
| :--- | :--- | :--- | :--- |
| **手機端（Mobile）** | `< 860px`（細分緊湊斷點 `640px` / `520px` / `380px`） | **`390 × 844`** | 自動切換觸屏殼層（`TaskManagementMobileShell`、`CustomerPortalMobileShell`、`MobileBottomSheet`、`#field` 三檔地圖抽屜）；頂欄固定置頂、僅主體捲動；保留 iOS 邊緣返回／抽屜手勢讓渡與 `safe-area-inset-*`。 |
| **平板端（Tablet）** | `860px – 1179px` | **`900 × 1024`** | 側欄可收折為 `74px` 圖示軌；列表＋詳情降為雙欄或抽屜疊層；複合篩選列允許折行或膠囊收合，嚴禁擠出橫向捲軸。 |
| **桌面端（Desktop）** | `>= 1180px`（超寬屏優化 `>= 1580px`） | **`1440 × 900`** | 完整 `WorkspaceShell`（`260px` 側欄 ＋ `60px` 頂欄）；任務管理五層降噪手風琴、對照結算三欄並排工作台。 |

---

## 6. 共用原語、CSS 層級與檔案規模防線

1. **優先複用無頭原語與抽屜組件**：按鈕、彈窗、下拉選單、氣泡卡、分頁與分段器一律優先使用 [src/ui/index.ts](./src/ui/index.ts)（`Button`、`Dialog`、`Popover`、`Menu`、`MoreMenu`、`Tabs`、`SegmentedControl`、`AppearanceSwitcher`）；手機抽屜統一複用 [MobileBottomSheet.tsx](./src/components/MobileBottomSheet.tsx)（標題列可點擊按鈕須標記 `data-no-swipe` 防手勢誤攔截）。
2. **CSS Cascade Layers 隔離機制**：[ui-foundation.css](./src/styles/ui-foundation.css) 定義 `@layer legacy, theme, base, ui-tokens, ui-components, utilities;`。新元件根容器加上 `data-ui-root=""` 即可獲得乾淨盒模型與 Tailwind v4 工具類，**嚴禁全域引入 `tailwindcss/preflight.css`** 以免破壞既有未遷移樣式。
3. **單檔規模控制**：新建前端元件控制在 **250–400 行內**（上限 500 行）；修改既有 `> 2,000` 行大型頁面時優先順手將子面板／抽屜無損切片為獨立檔案，禁止再新建上千行的頁面專屬 `.css` 檔。

---

## 7. 禁用反模式與三視口視覺驗收紅線（Visual QA Red Lines）

每次新建頁面或「快軌」UI 批次收尾時，實際渲染檢查 `1440×900`、`900×1024`、`390×844`（含深淺模式）須確保零觸犯以下紅線：

1. **禁獨立圖片上傳框（Dropzone）**：凡同時接收文字與圖片的輸入框（訂單備註、現場評論、AI 推文／品書識圖貼入、附言），**一律於輸入框右下角（單行框為右側）內嵌圖片上傳圖示鈕**，並支援拖拽（Drag & Drop）與剪貼簿貼上（Paste），僅選入圖片後才顯示縮圖列。
2. **禁橫向頁面溢出**：任何視口下 `document.documentElement.scrollWidth` 必須 `<= window.innerWidth`；Flex／Grid 子項含長社團名、URL 或客戶名時必設 `min-width: 0` 與截斷／換行策略。
3. **禁橫向 Tab 列縱向晃動與裸露捲軸**：手機端橫向捲動的 Tab 列（如概覽／基本資訊／舉辦日程、展廳切換）必須鎖定 `overflow-y: hidden` 並隱藏捲軸，不得出現上下滑動漏鎖。
4. **禁手機底部抽屜雙標題與頂欄捲走**：元件嵌入 `MobileBottomSheet` 時透過 `hideTitle` 或 `useMobileSheetHost` 對齊單一標題列，禁止外層抽屜與內層面板重複渲染兩行標題。
5. **禁窄按鈕中日文字單字斷行**：操作按鈕、狀態膠囊與篩選觸發器必加 `whitespace-nowrap` 與圖示 `shrink-0`，禁止出現「保／存」「篩／選」上下斷行。
6. **禁深色模式硬編碼亮底色漏光**：切換 `dark` 模式時，除地圖白紙板特例外，不得殘留寫死的亮白背景或低對比深灰字。
