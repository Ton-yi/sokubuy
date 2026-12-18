# 图片查看器 v2 交互规格

状态：设计定稿，待实现。验收：`tests/domain-v060-image-viewer-v2.test.ts`。纯函数契约（当前为桩）：`src/lib/image-viewer-chrome.ts`。
目标：看图优先，控件低调；需要时一眼看懂怎么用。手机与桌面分别优化。Props 公开 API 不变。

## 0. 现状盘点（只宣传真实支持的操作）

| 输入 | 现有行为（`useFieldImageViewerGesture.ts`，数学不改） |
| --- | --- |
| 滚轮／触控板捏合 | 以指针为中心缩放，下限为适配的 80%，上限取 200% 适配与 200% CSS 像素中较大者 |
| 双指张合 | 缩放 |
| 双击（同类指针 290ms、26px 内） | 适配 ↔ 2 倍 |
| 双击后按住上下拖 | 连续缩放（单指缩放） |
| 拖动 | 放大后平移；适配态越界 ≥60px：横向切换上一／下一张，纵向（上或下）关闭 |
| 单击图片 | 290ms 后切换控件显隐（已与双击区分） |
| 单击空白 | 关闭；菜单开着时只关菜单 |
| 右键 | 菜单：复制图片／复制图片 URL／顺时针旋转。Android 长按也会触发；**iOS 不触发**，不得宣传「长按」 |
| 键盘 | ←/→、`0` 重置、Esc、Ctrl/⌘+C 复制图片、Tab（控件隐藏时先唤出，否则循环）；菜单内 ↑↓ Home End Esc Tab |

不存在：`+`/`-` 键、`R` 键、双指旋转、全屏、下载／保存。v2 只新增 `+`/`-`/`R`/`?` 键与按钮入口，复用既有缩放／旋转数学。

## 1. 视觉基调

- 遮罩：`oklch(0.14 0 0 / calc(0.96 * var(--image-viewer-backdrop-alpha)))`，`backdrop-filter: blur(10px)`。色度为 0，不读 `--ui-hue-*`、`--ui-surface*`、`--ui-canvas`、`--ui-ink`、`--ui-accent*`，四种配色与浅深模式下观感一致。保留 `--image-viewer-backdrop-alpha`，空态拖拽淡出依赖它。
- 图片：`.field-image-viewer__surface` 仍 `inset: 0` 铺满；控件全部悬浮，不为控件让位。
- 浮岛 `.field-image-viewer__island`：`background: oklch(0.18 0 0 / 0.58)`；`backdrop-filter: blur(16px) saturate(1.2)`；`border: 1px solid oklch(1 0 0 / 0.1)`；`box-shadow: 0 4px 18px oklch(0 0 0 / 0.28)`；内边距 4px，按钮间距 2px。圆角桌面 12px、触控 999px。不用 `--ui-r-*`，因为它随场景（crisp／expressive）变化。
- 文字：主色 `oklch(0.96 0 0)`，次色 `oklch(0.78 0 0)`，字号 `.8125rem`，计数用 `font-variant-numeric: tabular-nums`。
- 图标按钮：桌面 36×36、图标 18；触控 44×44、图标 20。悬停 `oklch(1 0 0 / 0.1)`，按下 `/ 0.16`，禁用 `opacity: .38`；焦点 `outline: 2px solid oklch(0.92 0 0)`，`outline-offset: 2px`。
- 动效：显示用 `opacity var(--ui-dur-base) var(--ui-ease-spring)`，并让顶栏和底栏各向外位移 4px；隐藏用 `var(--ui-dur-slow)`。`prefers-reduced-motion: reduce` 下 `transform: none`，并设 `transition-property: opacity`，只保留淡入淡出。
- 颜色只用 `oklch(`、`var(--ui-`（仅时长／缓动）和本组件的 `--image-viewer-*`；禁止 `#hex`、`rgb(`、`hsl(`。

## 2. 布局

默认样式按触控优先编写；桌面在 `@media (hover: hover) and (pointer: fine)` 中覆盖；`@media (pointer: coarse)` 保证命中区 ≥ 44px。所有边距叠加已随方向映射的 `--image-viewer-safe-*`（内部是 `env(safe-area-inset-*)`）。

### 桌面

```
┌──────────────────────────────────────────────────┐
│ [品书图 3 · 3 / 9]                         [?][×] │ 顶栏距边 16px
│ (‹) ← 左缘悬停显现                 右缘悬停显现 → (›) │ 48px 圆形
│          [▢ ▢ ▣ ▢ ▢] 缩略图列    [− 100% + │ ⟳ ⋯] │ 距底 16px
└──────────────────────────────────────────────────┘
```

- 顶左岛 `.field-image-viewer__count`：显示「标题 · 计数」，标题取 label，已含分类（如「品书图 3」）。`max-width: min(52vw, 520px)`，超长省略。整个岛设 `aria-live="polite"`。
- 顶右岛：「?」说明按钮、「×」关闭按钮。
- 大箭头：48px，垂直居中，距边 16px。命中边缘区（`viewerEdgeZone`，宽 `clamp(72px, 14% 宽, 160px)`，经根节点 `data-edge` 表达）或 `:focus-visible` 时 opacity 1，其余时间 opacity 0，但仍可聚焦。
- 底部中：缩略图列，仅在 `viewerThumbStripEnabled`（鼠标、2–40 张）时渲染。缩略图 48×48，间距 6px，`object-fit: cover`；当前项 2px 内描边 `oklch(0.96 0 0)`，其余 opacity .6。列宽 `max-width: min(56vw, 640px)`，横向滚动；切换时 `scrollIntoView({ block: 'nearest', inline: 'nearest' })`。无 `url` 的条目（如聊天附件 `loadImage`）显示序号占位，不触发下载。窗口宽 < 720px 时隐藏缩略图列。
- 底部右岛：`[−] [100%] [+] │ [⟳] [⋯]`。百分比按钮即「重置缩放」，适配态 disabled。「⋯」锚定按钮上方打开既有菜单。

### 手机

```
┌─────────────────────────┐
│ [品书图 3 · 3 / 9]     [×] │ safe-top + 8px
│        （状态位）          │ 底部岛上方 12px
│ (‹)   [⟳][150%][⋯]   (›) │ safe-bottom + 12px
└─────────────────────────┘
```

- 上一张／下一张放在底部左右角（拇指区），44px。首张不渲染「‹」，末张不渲染「›」，沿用现状。读屏用户也能靠按钮切换。
- 底部中岛：旋转；重置（仅缩放时出现，显示百分比）；更多「⋯」，菜单含「保存到手机相册」／「复制图片 URL」／「操作说明」（不含旋转与复制图片），补上 iOS 没有长按菜单的缺口。不放 +/− 按钮。顶右岛仅留关闭按钮「×」。
- 不显示缩略图列，计数在顶栏。左岛 `max-width: calc(100% - 76px)`。

### 共用

- 状态位：toast、首次提示、缩放徽章共用底部岛上方居中的位置（桌面 `bottom: calc(76px + safe)`，手机 `calc(72px + safe)`）。优先级 toast > 徽章 > 提示，三者不同时出现。
- `.field-image-viewer__failure` 移出控件层：控件隐藏时仍可见，仍可点「重试」。
- 顶栏 `.field-image-viewer__toolbar` 可见时继续占有整条，防止误触空白而关闭。底部只有岛本身是 `pointer-events: auto`，岛之间的空隙穿透到图片。

## 3. 低调机制（`nextChromeVisibility`）

状态为 `{ input, visible, zooming, hoverChrome, focusInChrome, helpOpen }`。定义 `pinned = hoverChrome || focusInChrome || helpOpen`，`armIdle = visible && input === 'mouse' && !pinned`（`chromeIdleEligible`）。每个事件后先清除旧计时器，`armIdle` 为真时重设 `VIEWER_IDLE_HIDE_MS`（2500ms），到期发出 `idle-timeout`。

| 事件 | 结果 |
| --- | --- |
| `pointer-move`（mouse） | `input='mouse'`，`visible=true` |
| `pointer-move`（touch） | 仅 `input='touch'`，不改显隐 |
| `idle-timeout` | 满足 `chromeIdleEligible` 才 `visible=false`，否则不变 |
| `tap-image` | 说明面板开着：关面板，保持可见。否则切换 `visible`；隐藏时清 `focusInChrome`、`hoverChrome` |
| `reveal` | `visible=true`（空白处点击唤出用） |
| `zoom-start` | `zooming=true`；未 pinned 时 `visible=false`，pinned 时保持 |
| `zoom-end` | `zooming=false`，显隐不变 |
| `focus-in-chrome`／`focus-out-chrome` | 置／清 `focusInChrome`；进入时 `visible=true` |
| `hover-chrome`／`leave-chrome` | 置／清 `hoverChrome`；进入时 `visible=true`、`input='mouse'` |
| `help-open`／`help-close` | 置／清 `helpOpen`；打开时 `visible=true` |

- `compact = zooming`：隐藏 `[data-chrome-optional]`（箭头、缩略图列）；保留标题、计数、说明、关闭和底部操作岛（含重置）。
- 只有 `pointerType !== 'touch'`、`buttons === 0`、且距上次处理位移 ≥ 4px 的 `pointermove` 才计入，拖动平移不会唤出控件。触控输入不自动淡出。
- `zoom-start`／`zoom-end` 由 `isViewerZoomed(zoomRatio)`（|ratio − 1| > 0.01）翻转触发。
- 单击空白走 `resolveBackdropTap`，优先级：菜单 → 说明 → 控件隐藏则唤出 → 关闭。这样触控端隐藏控件后点空白不会误关；桌面上移动鼠标已先唤出控件，行为不变。
- 控件根节点 `data-chrome-visible="true|false"`，缩放时加 `data-chrome-compact`，隐藏时加 `inert`。焦点陷阱跳过 `[data-chrome-compact] [data-chrome-optional]` 内的按钮。进入 compact 时若焦点在被隐藏元素内，移到 dialog。
- 首次打开时控件可见；鼠标设备随即启动淡出计时。

## 4. 可发现性

- 首次提示 `ViewerHintBar`：`shouldShowFirstRunHint(storage)` 为真时，打开后 400ms 淡入。6000ms（`VIEWER_HINT_DURATION_MS`）后或首次 pointerdown／wheel／keydown 时消失，消失时调用 `markFirstRunHintSeen`；若显示不足 1.5s 就关闭查看器则不写入。存储用 `try { window.localStorage } catch { null }` 取得，不可用时不显示。键为 `sokubuy.imageViewer.hints.v1`，值为 `'1'`。文案来自 `viewerHintText(input, { multiple })`：1–3 行，每行 ≤24 字。元素设 `role="status"`、`pointer-events: none`。
- 操作说明 `ViewerHelpPanel`：「?」按钮或 `?` 键开关。鼠标端列出 `viewerShortcutList()`（用 `<kbd>`）和 `viewerGestureList('mouse')`；触控端只列 `viewerGestureList('touch')`。桌面面板锚定在「?」下方，宽 300px；手机为底部岛上方的卡片，`max-height: 60vh` 可滚动。打开后焦点移到面板的关闭按钮，关闭后回到「?」。
- 按钮 `title` 带快捷键：`退出 (Esc)`、`上一张 (←)`、`下一张 (→)`、`顺时针旋转 90° (R)`、`放大 (+)`、`缩小 (-)`、`重置缩放 (0)`、`操作说明 (?)`，并同时设置 `aria-keyshortcuts`。
- 缩放徽章 `.field-image-viewer__zoom-badge`：`zoomRatio` 变化时显示 `formatZoomPercent`，最后一次变化后 1200ms 淡出。设 `aria-hidden="true"`，读屏改读重置按钮的标签。
- 可选（P2）：放大时光标为 `grab`，拖动时为 `grabbing`。

## 5. 键盘（`resolveViewerKeyAction(key, { helpOpen, zoomed, menuOpen })`）

| 键 | 动作 |
| --- | --- |
| `Escape` | 菜单开 → `close-menu`；说明开 → `close-help`；否则 `close` |
| `?` | `toggle-help` |
| `ArrowLeft`／`ArrowRight` | `previous`／`next`（越界由组件忽略） |
| `+` `=`／`-` `_` | `zoom-in`／`zoom-out`，以视口中心为锚，倍率 `VIEWER_ZOOM_STEP`（1.25） |
| `0` | 已缩放时为 `zoom-reset`，否则 `null` |
| `r` `R` | `rotate` |
| 其余（含 Enter、Space、Tab、↑↓） | `null`，留给原生按钮或组件 |

- 说明面板与 `viewerShortcutList` 中的键名只用 `←` `→` `+` `-` `0` `R` `?` `Esc` `Tab`，复制显示为 `Ctrl`＋`C`（`mac: true` 时为 `⌘`＋`C`）。不列 Space、Home/End、↑↓、F 等未实现的键。
- Ctrl/⌘+C 和 Tab 仍由组件自己处理。只有不带 Ctrl、⌘、Alt 修饰的按键交给解析器；Shift 允许，因为 `?`、`+` 需要它。Escape 例外，任何情况都交给解析器。
- 说明面板开着时，其余按键照常生效，方便边看边试。
- `onCancel`（含 Android 返回手势）同样按「菜单 > 说明 > 查看器」的优先级处理。

## 6. 无障碍

- 根节点：`<dialog className="field-image-viewer" aria-modal="true" aria-label="图片阅览器">`。保留 `showModal()`、`data-no-swipe`，以及 `restoreTo`／打开者的焦点还原。
- 计数所在的岛设 `aria-live="polite"`，标题和计数一起播报。
- 每个按钮都有 `aria-label` 和 `title`。「⋯」加 `aria-haspopup="menu"` 与 `aria-expanded`；「?」加 `aria-expanded`。
- 缩略图：容器为 `<nav aria-label="图片缩略图">`，按钮 `aria-label="第 N 张：label"`，当前项 `aria-current="true"`。
- 说明面板：`role="dialog" aria-label="操作说明"`，非模态，嵌在查看器 dialog 内。

## 7. 模块切分与契约

| 文件 | 职责 | 行数上限 |
| --- | --- | --- |
| `src/components/FieldImageViewer.tsx` | 数据／加载／复制／菜单状态、dialog、键盘分发 | 360 |
| `image-viewer/ViewerChrome.tsx` | 顶栏、箭头、底部操作岛、`children` 插槽 | 400 |
| `image-viewer/ViewerThumbStrip.tsx` | 桌面缩略图列 | 400 |
| `image-viewer/ViewerHintBar.tsx` | 首次提示（纯渲染） | 400 |
| `image-viewer/ViewerHelpPanel.tsx` | 操作说明面板 | 400 |
| `image-viewer/useViewerChromeVisibility.ts` | 状态机、淡出计时、输入检测、事件处理器 | 400 |
| 建议 `image-viewer/ViewerContextMenu.tsx` | 菜单标记、漫游焦点、位置钳制（为 360 行腾空间） | 400 |
| `src/lib/image-viewer-chrome.ts` | 纯函数与常量 | 240 |
| `useFieldImageViewerGesture.ts` | 新增 `zoomRatio`、`zoomBy` | 400 |

`image-viewer/*` 只能被 `FieldImageViewer.tsx` 或同目录文件**静态**导入，不在别处引用，不用 `lazy()`。现状是 3 处 `lazy` 导入、约 17 处静态导入：子模块总是和 `FieldImageViewer` 落在同一个 chunk，不新增首屏负担，也不新增依赖。

类名：新增 `.field-image-viewer__island`、`__hint`、`__help`、`__thumbs`／`__thumb`、`__zoom-badge`。沿用 `__chrome`、`__toolbar`、`__count`、`__prev`、`__next`、`__transform`（旋转）、`__toast`、`__failure`、`__context-menu`、`__menu-item`。CSS 可写在 `field-image-viewer.css`，也可拆到 `image-viewer/*.css`，每个文件 ≤ 400 行。

`viewerEdgeZone(x, width)`：`x < zone` 为 `left`，`x > width − zone` 为 `right`；`x` 不在 `[0, width]` 内或输入非有限数时返回 `null`。

组件契约（测试用 SSR 渲染校验）：

- `ViewerChrome`（默认导出）的 props：`{ visible, compact, input, title, index, total, zoomRatio, canTransform, helpOpen, menuOpen?, edge?, onClose, onPrevious, onNext, onZoomIn, onZoomOut, onZoomReset, onRotate, onMore(anchor: HTMLElement), onToggleHelp, containerProps?, children? }`。
  - 根节点为 `div.field-image-viewer__chrome`，带 `data-chrome-visible`、`data-chrome-compact`、`data-edge`、`inert`。
  - 必须包含 `header.field-image-viewer__toolbar`。箭头沿用 `.field-image-viewer__prev`／`__next` 类名与「上一张图片」「下一张图片」标签，放在 `[data-chrome-optional]` 内。
  - 关闭按钮沿用「退出图片阅览器」，旋转按钮沿用「顺时针旋转图片 90°」；说明按钮标签含「操作说明」；更多按钮标签含「更多」。
  - 重置按钮标签含「重置缩放」，文本显示百分比。`input='mouse'` 时才渲染「放大」「缩小」按钮。
  - `canTransform=false` 时，旋转与缩放按钮 disabled。
- `ViewerThumbStrip`（默认导出）的 props：`{ entries: { id, label, url?, resource? }[], selectedIndex, onSelect(index) }`。少于 2 张时渲染 `null`。根节点为 `nav[data-chrome-optional]`；有 `url` 的条目用 `FieldCachedImage` 加 `alt=""`、`loading="lazy"`。
- `ViewerHintBar`（默认导出）的 props：`{ input, multiple, visible, leaving? }`。`visible=false` 时渲染 `null`；根节点为 `.field-image-viewer__hint[role=status]`。
- `ViewerHelpPanel`（默认导出）的 props：`{ input, open, onClose, mac?, multiple? }`，`multiple` 默认 `true`，单张图时传 `false` 以省略切换手势。`open=false` 时渲染 `null`；关闭按钮为「关闭操作说明」。
- 手势 hook 新增两项返回值：`zoomRatio`（当前缩放 ÷ 适配缩放，未测量时为 1），以及 `zoomBy(multiplier)`（以视口中心为锚走 `zoomFieldImage` 与 `FIELD_IMAGE_WHEEL_ZOOM_LIMITS`，平滑过渡）。只做增量，原有返回值不变。
- 菜单从「⋯」打开时，`ContextMenu` 增加 `anchor: 'button'`：位置取按钮上方（`y = rect.top − 菜单高 − 8`，`x = rect.right − 菜单宽`），再交给 `clampImageContextMenuPosition` 钳制。

## 8. 不做的事

不改 Props 公开 API、不改手势核心数学与阈值、不引入新依赖、不加全屏／下载／双指旋转／长按菜单宣传、不改现有菜单项文案。

## 9. 实现注意（既有约束，不能动）

- `.field-image-viewer` 与 `dialog.field-image-viewer[open]` 被 `FieldThumbnailHoverPreview.tsx`、`TaskEntryPanel.tsx`、`live-field/fieldNavigation.tsx` 当作选择器使用。
- 手势 hook 的 `interactiveSelector` 必须继续包含 `[role="menu"]` 与 `.field-image-viewer__toolbar`，`domain-v060-p0-…` 的伪元素 `closest` 断言依赖它。新增的岛类名可以追加，不能替换。
- p0 hook 测试锁定：空白处轻点调用 `onBackdropTap`，拖动或往返拖动不调用；图片上轻点 290ms 后调用 `onTap`。v2 只改 `FieldImageViewer` 对这些回调的处理（`resolveBackdropTap`），不改 hook 判定。
- `domain-v060-ai-confirmation` 断言 `<FieldImageViewer … initialImageId=`；`c6`、`personal-event-notes` 断言 `lazy(() => import('../FieldImageViewer.tsx'))`。默认导出与文件路径不变，`ImageViewerEntry` 类型导出不变。
- `switchImage` 依赖 `.field-image-viewer__prev`／`__next` 类名，在首张／末张时转移焦点；菜单依赖 `role="menu"`／`role="menuitem"` 及 `.field-image-viewer__menu-item`。
- `useFieldImageViewerGesture.ts` 当前 359 行，新增部分须控制在 400 行内。
