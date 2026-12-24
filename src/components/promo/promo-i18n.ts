import type { SupportedLocale } from '../../i18n/index.ts';

/**
 * Copy for the public `#promo` page, one row per string: [简体中文, 日本語, English].
 * Terms follow `src/i18n/glossary.ts`; Simplified Chinese always says 暗号 for passphrases.
 * Button names quoted in the import guide match the labels in `src/i18n/maps-manage-*.ts`.
 */
type Copy = readonly [zh: string, ja: string, en: string];
type CopyTree = { readonly [key: string]: Copy | CopyTree };
type Resolved<T> = T extends Copy ? string : { readonly [K in keyof T]: Resolved<T[K]> };

const COPY = {
  nav: {
    brand: ['ソクバイ', 'ソクバイ', 'Sokubuy'],
    aria: ['宣传页导航', 'ページ内ナビゲーション', 'Page navigation'],
    theater: ['演示影片', '紹介動画', 'Film'],
    playground: ['上手试试', '触って試す', 'Try it'],
    maps: ['C109 地图', 'C109 マップ', 'C109 maps'],
    languageAria: ['界面语言', '表示言語', 'Display language'],
    signIn: ['登录', 'ログイン', 'Sign in'],
    openApp: ['打开ソクバイ', 'ソクバイを開く', 'Open Sokubuy'],
  },

  hero: {
    eyebrow: ['ソクバイ v0.7.0 · Comiket 109', 'ソクバイ v0.7.0 · コミックマーケット109', 'Sokubuy v0.7.0 · Comiket 109'],
    titleLine1: ['C109 三天，', 'C109の3日間を、', 'Three days of C109,'],
    titleLine2: ['全队跑同一张清单。', 'ひとつのリストで。', 'one shared list.'],
    description: [
      '录单、排线、现场跑摊和对照结算，全队用的是同一份数据。东京 Big Sight 各展厅的地图模板也准备好了，免登录就能下载。',
      '依頼の登録、ルート作成、当日の買い回り、照合・精算まで、チーム全員が同じデータで動けます。東京ビッグサイト各ホールのマップテンプレートも、ログインなしでダウンロードできます。',
      'Requests, routes, booth runs, and reconciliation all share the same data. Map templates for the C109 halls at Tokyo Big Sight are ready too, with no sign-in needed to download them.',
    ],
    ctaMaps: ['下载 C109 地图', 'C109 マップをダウンロード', 'Get the C109 maps'],
    ctaWatch: ['看演示影片', '紹介動画を見る', 'Watch the film'],
    statHalls: ['份展厅模板', 'テンプレート', 'hall templates'],
    statBooths: ['个摊位（含各日版本）', 'スペース（日別版を含む）', 'booths across day versions'],
    statDays: ['天日程全部覆盖', '日間すべてに対応', 'event days covered'],
  },

  theater: {
    eyebrow: ['演示影片 · 2 分 24 秒', '紹介動画 · 2分24秒', 'Film · 2:24'],
    title: ['从录单到结算，跟一场 C109', '依頼登録から精算まで、C109を追いかける', 'One C109 run, from request to settlement'],
    description: [
      '影片跟随页面语言，也可以在这里单独切换。点章节可直接跳到对应片段。',
      '動画はページの表示言語に合わせて切り替わります。ここで個別に選ぶことも、チャプターから頭出しすることもできます。',
      'The film follows the page language, or pick one here. Choose a chapter to jump straight to it.',
    ],
    videoAria: ['ソクバイ v0.7.0 演示影片', 'ソクバイ v0.7.0 紹介動画', 'Sokubuy v0.7.0 film'],
    tracksAria: ['影片语言', '動画の言語', 'Film language'],
    play: ['播放影片', '動画を再生', 'Play the film'],
    previewStart: ['静音预览', 'ミュートで再生', 'Preview muted'],
    previewStop: ['结束预览', 'プレビューを終了', 'Stop preview'],
    loadError: [
      '影片暂时无法播放。请稍后重试，或换一个语言版本。',
      '動画を再生できません。時間をおいて再度お試しいただくか、別の言語版をお選びください。',
      'The film cannot be played right now. Try again later, or pick another language.',
    ],
    chaptersAria: ['影片章节', '動画のチャプター', 'Film chapters'],
    chapters: {
      act0: {
        title: ['全景', '全体像', 'Panorama'],
        detail: ['一场活动从头到尾要做的事', 'イベント1回分の流れをひと目で', 'Everything one event involves'],
      },
      act1: {
        title: ['会前：AI 录单与智慧排线', '準備：AI 入力と自動ルート', 'Before: AI intake and smart route'],
        detail: ['品书识图填单，再用 2-Opt 减少折返', 'お品書きを読み取り、2-Opt で折り返しを削減', 'Scan circle menus, then let 2-Opt cut backtracking'],
      },
      act2: {
        title: ['现场：印章、时间轮与队友气息圈', '当日：スタンプ、タイムホイール、メンバーの現在地', 'On site: stamps, time wheel, teammate halos'],
        detail: ['一按记结果，滞后定时回访，队友在哪看得到', 'ワンタップで記録、後回しは時刻を決めて再訪', 'Log results in one tap and set a time to revisit'],
      },
      act3: {
        title: ['会后：对照结算与客户总结', '精算：照合と依頼者まとめ画像', 'After: reconciliation and client summaries'],
        detail: ['少货分配清楚，每位客户一张长图', '不足分を割り当て、依頼者ごとに画像を作成', 'Split short buys, then make one image per client'],
      },
    },
  },

  playground: {
    eyebrow: ['免登录试玩', 'ログイン不要', 'No sign-in needed'],
    title: ['三个功能，直接上手', '3つの機能をその場で', 'Three features to try right here'],
    description: [
      '都是页面里的示例数据，不会保存，也不会发送给任何人。',
      'すべてページ内のサンプルです。保存も送信もされません。',
      'Everything here is sample data. Nothing is saved or sent.',
    ],
    stamp: {
      title: ['盖个章，结果就记好了', 'スタンプで購入結果を記録', 'Stamp the result'],
      description: [
        '全买到、部分买到、完售，各有一枚章。盖「少」之后可以改实买份数。',
        '全部購入・一部購入・完売の3種類。「少」を押すと購入数を調整できます。',
        'One stamp each for bought, partial, and sold out. Use FEW to adjust the count.',
      ],
      groupAria: ['购买结果印章', '購入結果のスタンプ', 'Purchase result stamps'],
      glyphAll: ['全', '全', 'ALL'],
      glyphPartial: ['少', '少', 'FEW'],
      glyphOut: ['无', '無', 'OUT'],
      wordAll: ['全买到', '全部購入', 'Bought'],
      wordPartial: ['部分买到', '一部購入', 'Partial'],
      wordOut: ['完售', '完売', 'Sold out'],
      wordPending: ['待购买', '未購入', 'To buy'],
      syncWaiting: ['盖章后同步给队友', '押すとメンバーに共有', 'Shared once stamped'],
      synced: ['已同步给 3 位队友', 'メンバー3人に共有済み', 'Synced to 3 teammates'],
      stepperAria: ['实买份数', '購入数', 'Copies bought'],
      decrease: ['减少 1 份', '1点減らす', 'One copy less'],
      increase: ['增加 1 份', '1点増やす', 'One copy more'],
      hintPending: ['选一枚章盖上去', 'スタンプを選んで押してください', 'Pick a stamp'],
      hintUndo: ['再按一次同一枚章可撤回', '同じスタンプをもう一度押すと取り消し', 'Press the same stamp again to undo'],
    },
    route: {
      title: ['智慧自动排线', '自動ルート最適化', 'Smart auto-route'],
      description: [
        '同样 9 个摊位，只调整先后顺序。可以来回切换对比。',
        '同じ9スペースを、回る順番だけ変えて比べられます。',
        'The same nine booths in a different order. Switch back and forth to compare.',
      ],
      before: ['原顺序', '元の順番', 'Before'],
      after: ['排线后', '最適化後', 'After'],
      run: ['智慧自动排线（2-Opt）', '自動ルート最適化（2-Opt）', 'Smart Auto-Route (2-Opt)'],
      revert: ['换回原顺序', '元の順番に戻す', 'Back to the first order'],
      crossings: ['{n} 处交叉', '交差 {n} か所', '{n} crossings'],
      synced: ['已实时同步给队友', 'メンバーにリアルタイム共有済み', 'Synced live to teammates'],
      entrance: ['入口', '入口', 'Entrance'],
      mapAria: [
        '9 个摊位的路线：{crossings}，全程 {distance}',
        '9スペースのルート：{crossings}、全長 {distance}',
        'Route through nine booths: {crossings}, {distance} in total',
      ],
    },
    summary: {
      title: ['客户总结长图', '依頼者まとめ画像', 'Client summary image'],
      description: [
        '选版式，再决定要不要加上汇率、手续费和核验印章。',
        'レイアウトを選び、為替・手数料や照合印を追加できます。',
        'Pick a layout, then add the exchange rate, fee, or verified seal.',
      ],
      layoutAria: ['长图版式', '画像レイアウト', 'Image layout'],
      layoutReceipt: ['经典明细单', '明細レシート版', 'Classic receipt'],
      layoutCatalog: ['品书图文版', 'お品書き図付き版', 'Illustrated oshinagaki'],
      extrasAria: ['附加内容', '追加する項目', 'Extras'],
      fxChip: ['汇率 + 5% 手续费', '為替＋手数料5%', 'FX rate + 5% fee'],
      sealChip: ['核验印章', '照合印', 'Verified seal'],
      sheetTitle: ['田中的 C109 明细', '田中様 C109 ご依頼明細', 'C109 summary for Tanaka'],
      subtotal: ['商品小计', '頒布物の小計', 'Items'],
      fee: ['手续费 5%', '手数料 5%', 'Service fee 5%'],
      total: ['合计', '合計', 'Total'],
      rateNote: [
        '示例汇率：100 JPY ≈ {cny} CNY / {usd} USD',
        'サンプルレート：100 JPY ≈ {cny} CNY / {usd} USD',
        'Sample rate: 100 JPY ≈ {cny} CNY / {usd} USD',
      ],
      seal: ['已核对', '済み', 'VERIFIED'],
    },
  },

  maps: {
    eyebrow: ['C109 地图下载', 'C109 マップ配布', 'C109 map downloads'],
    title: ['东京 Big Sight 展厅地图模板', '東京ビッグサイトのマップテンプレート', 'Map templates for Tokyo Big Sight'],
    description: [
      '摊位编号和位置都已标好，导入ソクバイ就能用。部分展厅各日配置不同，请按日程选对应的文件。',
      'スペース番号と位置は設定済みで、ソクバイに取り込めばすぐ使えます。日によって配置が変わるホールは、日程に合ったファイルをお選びください。',
      'Booth numbers and positions are already set, ready to import into Sokubuy. Some halls change layout by day, so pick the file that matches your schedule.',
    ],
    filterAria: ['按活动日筛选', '開催日で絞り込み', 'Filter by event day'],
    filterAll: ['全部', 'すべて', 'All'],
    filterDay: ['第 {day} 天 · {date}', '{day}日目 · {date}', 'Day {day} · {date}'],
    allTitle: ['一次下载全部展厅', '全ホールをまとめてダウンロード', 'Every hall in one download'],
    allDescription: [
      '{halls} 份含底图的模板和一份说明，共 {booths} 个摊位。解压后再逐份导入。',
      '背景画像入りテンプレート{halls}点と説明書、計{booths}スペース分。展開してから1点ずつ取り込んでください。',
      '{halls} templates with floorplan images plus a readme, {booths} booths in all. Unzip first, then import them one by one.',
    ],
    allButton: ['下载全部（ZIP · {size}）', '一括ダウンロード（ZIP · {size}）', 'Download all (ZIP · {size})'],
    prefixRange: ['编号前缀', 'ブロック記号', 'Block prefixes'],
    booths: ['摊位', 'スペース', 'Booths'],
    cells: ['格子', '枠', 'Cells'],
    floorplanSize: ['底图尺寸', '背景画像サイズ', 'Floorplan size'],
    preview: ['预览地图', 'マップをプレビュー', 'Preview map'],
    downloadPackage: ['下载含底图模板', '背景画像入りをダウンロード', 'Download with floorplan'],
    downloadPlain: ['仅摊位坐标', '座標データのみ', 'Coordinates only'],
    downloadAria: ['{action}：{hall}（{size}）', '{action}：{hall}（{size}）', '{action}: {hall} ({size})'],
    disclaimer: [
      '模板由ソクバイ整理，并非主办方发布的官方配置图。摊位配置请以官方场刊为准。',
      'テンプレートはソクバイが独自に作成したもので、主催者公式の配置図ではありません。最新の配置は公式カタログでご確認ください。',
      'These templates are made by Sokubuy and are not official floor maps. Check the official event catalog for the final layout.',
    ],
    guide: {
      title: ['三步导入', '取り込みは3ステップ', 'Import in three steps'],
      step1Title: ['下载模板', 'テンプレートをダウンロード', 'Download a template'],
      step1Body: [
        '只跑一两个展厅，就下载对应的含底图模板。下载了全部展厅的 ZIP，请先解压。',
        '必要なホールだけなら、背景画像入りのファイルを個別に。全ホールの ZIP は先に展開してください。',
        'For one or two halls, download each file with its floorplan. If you took the ZIP with every hall, unzip it first.',
      ],
      step2Title: ['拖进「地图与模板」', '「マップとテンプレート」へドロップ', 'Drop it into Maps & Templates'],
      step2Body: [
        '登录后打开团队的「地图与模板」，把 JSON 文件逐个拖进去，选好会场和展厅再保存。',
        'ログインしてチームの「マップとテンプレート」を開き、JSON ファイルを1つずつドロップ。会場とホールを選んで保存します。',
        'Sign in, open Maps & Templates for your team, and drop in the JSON files one at a time. Choose the venue and hall, then save.',
      ],
      step3Title: ['套用到活动', 'イベントに適用', 'Apply it to your event'],
      step3Body: [
        '在 C109 活动里点「套用到活动」，按下载卡片上标的日程勾选举办日。',
        'C109 のイベントで「イベントに適用」を選び、ダウンロードカードの日程に合わせて開催日を指定します。',
        'In your C109 event, choose "Apply to event" and tick the days shown on the download card.',
      ],
    },
    modal: {
      title: ['{hall} · 地图预览', '{hall} · マッププレビュー', '{hall} · Map preview'],
      close: ['关闭预览', 'プレビューを閉じる', 'Close preview'],
      loading: ['正在读取地图…', 'マップを読み込み中…', 'Loading the map…'],
      loadError: ['地图读取失败，请检查网络后重试。', 'マップを読み込めませんでした。通信環境をご確認のうえ、再度お試しください。', 'Could not load the map. Check your connection and try again.'],
      retry: ['重试', '再試行', 'Try again'],
      canvasAria: ['{hall}，共 {booths} 个摊位', '{hall}、全{booths}スペース', '{hall}, {booths} booths'],
      gestureHint: ['拖动平移，滚轮或双指缩放', 'ドラッグで移動、ホイールまたはピンチで拡大・縮小', 'Drag to pan; scroll or pinch to zoom'],
      zoomIn: ['放大', '拡大', 'Zoom in'],
      zoomOut: ['缩小', '縮小', 'Zoom out'],
      fit: ['适应窗口', '全体を表示', 'Fit to window'],
      showFloorplan: ['显示底图', '背景画像を表示', 'Show floorplan'],
      showLabels: ['显示摊位编号', 'スペース番号を表示', 'Show booth numbers'],
      searchLabel: ['查找摊位', 'スペースを探す', 'Find a booth'],
      searchPlaceholder: ['例：{code}', '例：{code}', 'e.g. {code}'],
      searchEmpty: ['这张图里没有「{code}」', '「{code}」はこのマップにありません', 'No booth "{code}" on this map'],
      searchClear: ['清除查找', '検索をクリア', 'Clear search'],
    },
  },

  footer: {
    title: ['开场之前，先把清单理好', '開場前に、リストの準備を', 'Get the list ready before doors open'],
    description: [
      '登录后建一个团队，把暗号发给队友，大家就能进入同一场活动。',
      'ログインしてチームを作り、合言葉を共有すれば、メンバーが同じイベントに参加できます。',
      'Sign in, create a team, and share the passphrase so your teammates can join the same event.',
    ],
    signIn: ['登录并建立团队', 'ログインしてチームを作成', 'Sign in and create a team'],
    demo: ['免登录体验现场演练', 'ログイン不要で体験', 'Try the demo, no sign-in'],
    glossary: ['同人即卖会用语对照', '同人即売会用語集', 'Doujin event glossary'],
    backToTop: ['回到顶部', 'ページ上部へ', 'Back to top'],
    legal: ['即売会オーダーメイド · ソクバイ', '即売会オーダーメイド · ソクバイ', 'Sokubuy (即売会オーダーメイド)'],
  },
} as const satisfies CopyTree;

export type PromoCopy = Resolved<typeof COPY>;

const isCopy = (value: Copy | CopyTree): value is Copy => Array.isArray(value);

function resolveTree(tree: CopyTree, index: 0 | 1 | 2): unknown {
  return Object.fromEntries(Object.entries(tree).map(([key, value]) => [
    key, isCopy(value) ? value[index] : resolveTree(value, index),
  ]));
}

const RESOLVED: Readonly<Record<SupportedLocale, PromoCopy>> = {
  'zh-CN': resolveTree(COPY, 0) as PromoCopy,
  ja: resolveTree(COPY, 1) as PromoCopy,
  en: resolveTree(COPY, 2) as PromoCopy,
};

/** Returns the same object for a locale every time, so it is safe in dependency lists. */
export function resolvePromoCopy(locale: SupportedLocale): PromoCopy {
  return RESOLVED[locale] ?? RESOLVED['zh-CN'];
}

/** Fills `{name}` slots; unknown slots stay visible so a missing value is easy to spot. */
export function fillPromoCopy(template: string, params: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => String(params[key] ?? match));
}
