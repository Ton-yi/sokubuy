/**
 * 同人即売会 中日英标准术语对照（ソクバイ / Sokubuy i18n 词库基准）
 *
 * - 日文与英文译稿（login / showcase 及门户、现场文案的 -ja / -en）一律以此表为准，
 *   不另造直译词。新增词条时保持 `domain.camelCase` 形式的 key 不变，
 *   已发布的 key 不改名，只补充或修订释义。
 * - 本模块只供门户／介绍页与译稿审校使用，不得被 #field 入口或
 *   `src/i18n/index.ts` 静态引入。
 */

export type GlossaryDomain = 'catalog' | 'venue' | 'purchase' | 'deferral' | 'collaboration' | 'settlement' | 'workspace';

export type GlossaryLanguageMeta = {
  readonly code: 'zh-CN' | 'ja' | 'zh-TW' | 'en';
  readonly label: string;
  readonly active: boolean;
};

/**
 * 术语页支持的语言列定义：当前已上线简体中文、日本語与 English，
 * 后续新增繁体中文时，在此将 `active` 置为 `true` 并在词条 `translations` 补充对应译文即可自动呈现。
 */
export const GLOSSARY_LANGUAGES: readonly GlossaryLanguageMeta[] = [
  { code: 'zh-CN', label: '简体中文', active: true },
  { code: 'ja', label: '日本語', active: true },
  { code: 'zh-TW', label: '繁體中文', active: false },
  { code: 'en', label: 'English', active: true },
];

export type DoujinGlossaryEntry = {
  readonly key: string;
  readonly zhCN: string;
  readonly ja: string;
  readonly reading: string;
  readonly domain: GlossaryDomain;
  readonly usageNote: string;
  readonly usageNoteJa?: string;
  readonly usageNoteEn?: string;
  /** 多语言扩展槽位：en 已全量填写，zh-TW 等后续语种直接补填即可自动展示。 */
  readonly translations?: Readonly<Partial<Record<'zh-TW' | 'en', string>>>;
};

export const DOUJIN_GLOSSARY: readonly DoujinGlossaryEntry[] = [
  /* ---------------------------------------------------------------- catalog */
  {
    key: 'catalog.menu', zhCN: '品书', ja: 'お品書き', reading: 'おしながき', domain: 'catalog',
    usageNote: '社团公开的頒布物一览图／清单。「品书识图」译作「お品書き読み取り」，不要写成「メニュー」或「カタログ」（カタログ专指主办方场刊）。',
    usageNoteJa: 'サークル公開の頒布物一覧。画像読み取りは「お品書き読み取り」（主催冊子のカタログとは区別）。',
    translations: { en: 'Catalog / Menu' }, usageNoteEn: 'The list or image of everything a circle is offering (oshinagaki). Write "circle menu" in prose; the printed guide sold by the organizer is the "event catalog".',
  },
  {
    key: 'catalog.circleName', zhCN: '社团名', ja: 'サークル名', reading: 'サークルめい', domain: 'catalog',
    usageNote: '摊主（社团）的名称。个人摊也称サークル；作者个人名另用「作家名」或「ペンネーム」。',
    usageNoteJa: '出展サークルの名称。個人出展も「サークル」表記に統一します。',
    translations: { en: 'Circle Name' }, usageNoteEn: 'Name of the exhibiting circle. One-person tables are circles too; refer to the individual creator as "artist" or "pen name".',
  },
  {
    key: 'catalog.newAndBack', zhCN: '新刊・旧刊', ja: '既刊・新刊', reading: 'きかん・しんかん', domain: 'catalog',
    usageNote: '本场首发为「新刊」，往期作品为「既刊」。界面标签分开使用，列举时按现场习惯写「新刊・既刊」亦可。',
    usageNoteJa: '当該イベント初頒布を「新刊」、過去作品を「既刊」と表記します。',
    translations: { en: 'New / Backlist' }, usageNoteEn: '"New" means first released at this event (shinkan); "Backlist" means earlier titles still on offer (kikan). Use them as separate labels in the UI.',
  },
  {
    key: 'catalog.item', zhCN: '摊位商品', ja: '頒布物', reading: 'はんぷぶつ', domain: 'catalog',
    usageNote: '同人场合称「頒布」而非「販売」。泛指本、周边、CD 等；单件可简称「アイテム」，但正式文案优先「頒布物」。',
    usageNoteJa: '同人誌・グッズ・CD等の総称。「商品・販売」ではなく「頒布物」に統一。',
    translations: { en: 'Item / Goods' }, usageNoteEn: 'Anything a circle offers: books, goods, CDs, and so on. Use "item" for a single entry and "goods" for non-book merchandise.',
  },
  {
    key: 'catalog.price', zhCN: '頒布价', ja: '頒布価格', reading: 'はんぷかかく', domain: 'catalog',
    usageNote: '社团标示的价格。表格列头可缩为「頒布価格」或「価格」，避免「販売価格」「定価」。',
    usageNoteJa: 'サークル提示の価格。狭い列見出しでは「価格」に短縮します。',
    translations: { en: 'Unit Price' }, usageNoteEn: 'Price per item as listed by the circle. Shorten to "Price" in narrow column headers; avoid "retail price".',
  },
  /* ------------------------------------------------------------------ venue */
  {
    key: 'venue.space', zhCN: '摊位', ja: 'スペース', reading: 'スペース', domain: 'venue',
    usageNote: '会场内分配给社团的桌位。不要译作「ブース」（企业展区用语）。',
    usageNoteJa: 'サークルに割り当てられた配置区画。企業向けの「ブース」は使いません。',
    translations: { en: 'Booth / Space' }, usageNoteEn: 'The table area assigned to a circle. Use "booth" in the UI; "space" is the literal Japanese term and also fine in prose. Call company exhibits "corporate booths".',
  },
  {
    key: 'venue.halfSpace', zhCN: 'a / b 半摊', ja: '半スペース（a/b）', reading: 'はんスペース', domain: 'venue',
    usageNote: '一张桌分为 a、b 两个半格，编号如「A-01a」。地图图例可简写「a / b」。',
    usageNoteJa: '1机を a・b に分割した区画（例：A-01a）。凡例では「a / b」と略記します。',
    translations: { en: 'Half Space (a/b)' }, usageNoteEn: 'One table split into halves a and b, numbered like A-01a. Map legends may shorten this to "a / b".',
  },
  {
    key: 'venue.mergedSpace', zhCN: '合摊', ja: '合体スペース', reading: 'がったいスペース', domain: 'venue',
    usageNote: '相邻多个スペース由同一社团或合作社团共用，编号如「A-02ab」。图例可简写「合体」。',
    usageNoteJa: '隣接スペースを連結した配置（例：A-02ab）。凡例では「合体」と略記します。',
    translations: { en: 'Joined Space' }, usageNoteEn: 'Adjacent spaces shared by one circle or partner circles, numbered like A-02ab. Map legends may shorten this to "Joined".',
  },
  {
    key: 'venue.spaceNumber', zhCN: '摊位编号', ja: '配置番号', reading: 'はいちばんごう', domain: 'venue',
    usageNote: '「東1ホール A-01a」式的完整编号。说明文中可称「スペース番号」，表格列头用「配置」。',
    usageNoteJa: '「東1ホール A-01a」のような配置識別。狭い列見出しは「配置」を使用。',
    translations: { en: 'Booth No.' }, usageNoteEn: 'The full location code, such as "東1ホール A-01a". Write "booth number" in sentences and "Booth" in narrow column headers.',
  },
  {
    key: 'venue.hall', zhCN: '展厅', ja: 'ホール', reading: 'ホール', domain: 'venue',
    usageNote: '直接沿用会场名称，如「東1ホール」「西2ホール」。不翻作「展示ホール」。',
    usageNoteJa: '「東1ホール」「西2ホール」など会場の呼称をそのまま使用します。',
    translations: { en: 'Hall' }, usageNoteEn: 'Follow the venue\'s own naming, such as "East Hall 1" or "West Hall 2". Hall names entered by users are never translated.',
  },
  {
    key: 'venue.layoutMap', zhCN: '摊位地图', ja: '配置図', reading: 'はいちず', domain: 'venue',
    usageNote: '主办方公布的サークル配置图。ソクバイ内的可编辑地图称「マップテンプレート」，发布版本称「配置図」。',
    usageNoteJa: '公開用の配置図は「配置図」、編集用の雛形は「マップテンプレート」と呼び分けます。',
    translations: { en: 'Floor Map' }, usageNoteEn: 'The booth layout published for an event. The editable, reusable source is a "map template"; keep the two terms separate.',
  },
  {
    key: 'venue.wallCircle', zhCN: '壁摊（大手）', ja: '壁サークル', reading: 'かべサークル', domain: 'venue',
    usageNote: '沿会场墙面配置的人气社团，通常需要外排长列。シャッター前同理。',
    usageNoteJa: '会場壁際に配置された大手サークル。待機列が長くなりやすい配置を指します。',
    translations: { en: 'Wall Circle' }, usageNoteEn: 'A popular circle placed along the hall wall (kabe), usually with a long line that runs outside. Shutter-side circles are treated the same way.',
  },
  {
    key: 'venue.route', zhCN: '路线', ja: '動線・ルート', reading: 'どうせん・ルート', domain: 'venue',
    usageNote: '跑摊顺序称「ルート」；会场人流方向称「動線」。按钮用「ルート」，说明文可并用。',
    usageNoteJa: '巡回順は「ルート」、人流の方向は「動線」と使い分けます。',
    translations: { en: 'Route' }, usageNoteEn: 'The order in which booths are visited. For the direction of crowd movement inside the venue, write "foot traffic".',
  },
  /* --------------------------------------------------------------- purchase */
  {
    key: 'purchase.rounds', zhCN: '跑摊', ja: '買い回り', reading: 'かいまわり', domain: 'purchase',
    usageNote: '按清单在会场内依次购买。负责人称「買い出し担当」；口语「買い回り」比「巡回」更地道。',
    usageNoteJa: 'リストに沿ってスペースを回る行動全般。担当メンバーは「買い出し担当」。',
    translations: { en: 'Booth Run' }, usageNoteEn: 'Working through the list booth by booth at the venue. The person doing it is the "runner".',
  },
  {
    key: 'purchase.queue', zhCN: '排队中', ja: '並び中', reading: 'ならびちゅう', domain: 'purchase',
    usageNote: '执行状态之一。队列本身称「列」或「待機列」；状态标签用「並び中」。',
    usageNoteJa: '待機列に並んでいる実行状態。列そのものは「列」「待機列」と表記。',
    translations: { en: 'In Line' }, usageNoteEn: 'Progress status: the runner is waiting at the booth. Call the line itself "line"; keep "queue" for lists inside the app, such as the signing queue.',
  },
  {
    key: 'purchase.done', zhCN: '已购', ja: '購入済み', reading: 'こうにゅうずみ', domain: 'purchase',
    usageNote: '购买结果。图例可缩为「購入済」。',
    usageNoteJa: '購入完了の状態。狭い凡例では「購入済」と短縮できます。',
    translations: { en: 'Bought' }, usageNoteEn: 'Purchase result: the full requested quantity was bought. Preferred over "Purchased" because it fits badges and legends.',
  },
  {
    key: 'purchase.partial', zhCN: '部分买到', ja: '一部購入', reading: 'いちぶこうにゅう', domain: 'purchase',
    usageNote: '购买结果：清单中只买到一部分（限购、少货）。不足部分进入「不足分の割り当て」。',
    usageNoteJa: '購入数制限や在庫不足で一部のみ入手できた状態。不足分は割り当て対象になります。',
    translations: { en: 'Partial' }, usageNoteEn: 'Purchase result: only part of the request was bought because of purchase limits or low stock. The missing units go to shortage allocation.',
  },
  {
    key: 'purchase.soldOut', zhCN: '完售', ja: '完売', reading: 'かんばい', domain: 'purchase',
    usageNote: '社团已售罄。与「頒布終了」同义；结果标签统一用「完売」。',
    usageNoteJa: '頒布終了・売り切れの状態。結果ラベルは「完売」に統一します。',
    translations: { en: 'Sold Out' }, usageNoteEn: 'The circle has none left (kanbai). Use this one label for every out-of-stock result.',
  },
  {
    key: 'purchase.signature', zhCN: '签绘・色纸', ja: 'サイン・色紙', reading: 'サイン・しきし', domain: 'purchase',
    usageNote: '现场签名、色纸等特殊请求。是否可行取决于社团，界面只记录请求，不承诺结果。',
    usageNoteJa: '現場でのサイン・スケブ・色紙依頼の記録用。対応可否はサークル方針に準じます。',
    translations: { en: 'Signing / Shikishi' }, usageNoteEn: 'Requests for autographs, sketches, or shikishi boards. The circle decides whether to accept; the app records the request and promises nothing.',
  },
  {
    key: 'purchase.hold', zhCN: '预留', ja: '取り置き', reading: 'とりおき', domain: 'purchase',
    usageNote: '社团事先为特定人保留的頒布物。与客户在ソクバイ内的「依頼」不同。',
    usageNoteJa: 'サークル側で事前に確保された分。アプリ内の「依頼」とは区別します。',
    translations: { en: 'Reserved / Hold' }, usageNoteEn: 'Stock the circle has set aside for a named person (torioki). Not the same as a client request inside Sokubuy.',
  },
  /* --------------------------------------------------------------- deferral */
  {
    key: 'deferral.later', zhCN: '滞后（稍后再买）', ja: '後回し', reading: 'あとまわし', domain: 'deferral',
    usageNote: '列太长、尚未开摊或等签绘时暂缓，路线照常前进。按钮用「後回し」，取消用「後回しを解除」。',
    usageNoteJa: '長蛇の列や設営中などで一時保留し、先にルートを進める操作。',
    translations: { en: 'Deferred' }, usageNoteEn: 'Set aside for now because the line is too long, the booth is not open yet, or a signing is pending; the route moves on. Buttons use "Defer" and "Undo defer".',
  },
  {
    key: 'deferral.revisit', zhCN: '回访', ja: '再訪', reading: 'さいほう', domain: 'deferral',
    usageNote: '对已後回し的スペース再次前往。提醒文案如「再訪の時間です」。',
    usageNoteJa: '後回しにしたスペースへ改めて向かうこと。通知は「再訪の時間です」など。',
    translations: { en: 'Revisit' }, usageNoteEn: 'Going back to a deferred booth. Reminder copy reads "Time to revisit".',
  },
  /* ---------------------------------------------------------- collaboration */
  {
    key: 'collaboration.passphrase', zhCN: '合言葉', ja: '合言葉', reading: 'あいことば', domain: 'collaboration',
    usageNote: '加入团队、活动或访问空间用的口令。中日文同形，界面不另加引号。',
    usageNoteJa: 'チーム・イベント参加や招待用のパスフレーズ。日中とも「合言葉」に統一。',
    translations: { en: 'Passphrase' }, usageNoteEn: 'Shared phrase for joining a team, event, or shared space (aikotoba). Never call it a "password", which refers to account sign-in.',
  },
  {
    key: 'collaboration.proxy', zhCN: '委托代购', ja: '委託・代行', reading: 'いたく・だいこう', domain: 'collaboration',
    usageNote: '受他人委托代为购买称「買い出し代行」。注意同人语境中「委託」也指社团寄售他人作品，需结合上下文。',
    usageNoteJa: '買い出しを請け負う場合は「代行」。サークル間の委託頒布とは文脈で区別します。',
    translations: { en: 'Proxy Buying' }, usageNoteEn: 'Buying at the event on behalf of someone else. A circle selling another circle\'s work (itaku) is "consignment", not proxy buying.',
  },
  {
    key: 'collaboration.runner', zhCN: '跑摊人', ja: '買い出し担当', reading: 'かいだしたんとう', domain: 'collaboration',
    usageNote: '在现场实际购买的成员（购买人）。录入人另称「記録担当」。',
    usageNoteJa: '会場で購入を行う担当メンバー。記録・確認役は「記録担当」と区別します。',
    translations: { en: 'Runner / Buyer' }, usageNoteEn: 'The member who actually buys at the venue. The person who enters and checks the record is the "recorder".',
  },
  {
    key: 'collaboration.client', zhCN: '客户', ja: '依頼者', reading: 'いらいしゃ', domain: 'collaboration',
    usageNote: '委托代购的一方。对客户本人的文案用「ご依頼者様」或「お客様」，团队内部列表用「依頼者」。',
    usageNoteJa: '買い出しを依頼した相手。管理画面では「依頼者」、本人向けは「ご依頼者様」。',
    translations: { en: 'Client' }, usageNoteEn: 'The person who asked the team to buy for them. Use "client" in team views; in the portal, address them directly as "you".',
  },
  /* ------------------------------------------------------------- settlement */
  {
    key: 'settlement.reconcile', zhCN: '对照结算', ja: '照合・精算', reading: 'しょうごう・せいさん', domain: 'settlement',
    usageNote: '核对原需与实购（照合）后结清金额（精算）。导航标签可缩为「精算」。',
    usageNoteJa: '予定と実績を突き合わせる「照合」と、金額を確定する「精算」の総称。',
    translations: { en: 'Reconciliation' }, usageNoteEn: 'Checking requested against bought quantities, then settling the amounts. Use "settlement" when only the money side is meant.',
  },
  {
    key: 'settlement.shortage', zhCN: '少货分配', ja: '不足分の割り当て', reading: 'ふそくぶんのわりあて', domain: 'settlement',
    usageNote: '实购少于需求时，逐件决定归属的依頼者。短标签用「割り当て待ち」。',
    usageNoteJa: '依頼数より購入数が少ない場合に依頼者へ配分する処理。短い表記は「割り当て待ち」。',
    translations: { en: 'Shortage Allocation' }, usageNoteEn: 'Deciding, unit by unit, which clients receive the items when fewer were bought than requested. The short label is "Unallocated".',
  },
  {
    key: 'settlement.freeze', zhCN: '按日冻结', ja: '日別確定', reading: 'ひべつかくてい', domain: 'settlement',
    usageNote: '按活动日确定精算版本，确定后不再改写。补正另建新版本，称「補正」。',
    usageNoteJa: '開催日ごとに精算内容を確定すること。確定後の修正は「補正」として別管理します。',
    translations: { en: 'Daily Freeze' }, usageNoteEn: 'Locks the settlement version for one event day. A frozen version is never rewritten; later changes are saved as a new version called a "correction".',
  },
  /* --------------------------------------------------- Wave 11 unified UI */
  {
    key: 'catalog.catalogImageShort', zhCN: '品书图', ja: '品書き', reading: 'しながき', domain: 'catalog',
    usageNote: '卡片缩略图、切换按钮与窄屏标签统一简写为「品書き」，避免长词挤压排版；说明句中可使用「お品書き画像」。',
    usageNoteJa: 'カードやボタンなどの狭いUIでは「品書き」に短縮。説明文では「お品書き画像」を使用。',
    translations: { en: 'Menu' }, usageNoteEn: 'Short label for card thumbnails, toggles, and narrow tabs. Write "menu image" in full sentences.',
  },
  {
    key: 'venue.boothPhotoShort', zhCN: '摊位图', ja: 'スペース', reading: 'スペース', domain: 'venue',
    usageNote: '缩略图切换、图片分类标签等紧凑位置统一简写为「スペース」，与「品書き」成对呈现。',
    usageNoteJa: 'サムネイルや分類タブの短いラベルでは「スペース」に統一（「品書き」と対で表示）。',
    translations: { en: 'Booth' }, usageNoteEn: 'Short label for booth photos in thumbnail toggles and image categories, shown side by side with "Menu". Write "booth photo" in full sentences.',
  },
  {
    key: 'venue.blockPrefix', zhCN: '摊位编号前缀', ja: 'ブロック記号', reading: 'ブロックきごう', domain: 'venue',
    usageNote: '如 A、あ、東 等编号前缀。地图编辑、筛选与现场设置统一使用「ブロック記号」，不混用「接頭辞」。',
    usageNoteJa: 'A・あ・東などの配置番号の記号。マップ・絞り込み・設定全体で「ブロック記号」に統一。',
    translations: { en: 'Block Prefix' }, usageNoteEn: 'The leading block mark in a booth number, such as A, あ, or 東. Use the same term in the map editor, filters, and field settings.',
  },
  {
    key: 'venue.gridCell', zhCN: '摊位格子', ja: '枠', reading: 'わく', domain: 'venue',
    usageNote: '地图模板上的摊位方格统一译作「枠」（含「分割なし」「横並び · 左 a、右 b」）；仅在路线步距度量时保留「マス」。',
    usageNoteJa: '配置図上のスペース区画は「枠」に統一（ルート距離の単位のみ「マス」を使用）。',
    translations: { en: 'Cell' }, usageNoteEn: 'One booth square on a map template, whether undivided or split into a and b. Route distance is counted in "steps", not cells.',
  },
  {
    key: 'purchase.pendingPrice', zhCN: '待补价', ja: '価格未入力', reading: 'かかくみにゅうりょく', domain: 'purchase',
    usageNote: '参考单价或现场单价尚未填写时的状态标签与单元格按钮文案；与「¥0 無料」严格区分。',
    usageNoteJa: '価格が未入力の状態表示・ボタン文言。「¥0 無料」とは明確に区別します。',
    translations: { en: 'Price TBD' }, usageNoteEn: 'Status and button label when no reference or on-site price has been entered. Strictly separate from "¥0 Free".',
  },
  {
    key: 'purchase.maxPrice', zhCN: '单价上限', ja: '上限価格', reading: 'じょうげんかかく', domain: 'purchase',
    usageNote: '客户或录单设置的最高可接受单价。全站界面、客户门户与 Excel 模板统一为「上限価格」。',
    usageNoteJa: '許容できる最高単価。管理画面・依頼者ポータル・Excel すべて「上限価格」に統一。',
    translations: { en: 'Max Price' }, usageNoteEn: 'The highest unit price the client will accept. It applies per item and is not a total budget.',
  },
  {
    key: 'purchase.cancelled', zhCN: '已取消', ja: 'キャンセル', reading: 'キャンセル', domain: 'purchase',
    usageNote: '任务或购买结果取消状态，短标签与筛选选项统一用「キャンセル」。',
    usageNoteJa: '取り消された状態。バッジや絞り込みでは簡潔に「キャンセル」に統一。',
    translations: { en: 'Cancelled' }, usageNoteEn: 'Status of a cancelled task or purchase. Spell it with a double "l" everywhere; the button that closes a dialog is "Cancel".',
  },
  {
    key: 'purchase.tempOrder', zhCN: '现场追加', ja: '一時追加・現場追加', reading: 'いちじついか・げんばついか', domain: 'purchase',
    usageNote: '现场临时新增的委托项。界面标签用「一時追加」或「現場追加」；底层默认客户标识仍保持语系无关稳定值。',
    usageNoteJa: '現場で追加した依頼。UI表示は「一時追加」「現場追加」とし、保存用の既定識別子は言語非依存で維持。',
    translations: { en: 'On-site Add' }, usageNoteEn: 'A request added during the event itself. Only the label is translated; the stored default client identifier stays the same in every language.',
  },
  {
    key: 'deferral.signing', zhCN: '签名滞后', ja: 'サイン待機', reading: 'サインたいき', domain: 'deferral',
    usageNote: '双滞后模式下专门用于签绘／色纸等候的提醒队列；短开关用「通常／サイン」。',
    usageNoteJa: '後回し2種モードでサイン・色紙待ちを管理する枠。短い切替では「通常／サイン」を使用。',
    translations: { en: 'Signing Queue' }, usageNoteEn: 'Separate reminder list for signing and shikishi waits when dual deferral is on. The compact toggle reads "Regular / Signing".',
  },
  {
    key: 'workspace.owner', zhCN: '拥有者', ja: '所有者', reading: 'しょゆうしゃ', domain: 'workspace',
    usageNote: '团队与活动的最高权限角色统一译作「所有者」（原拥有者称「元所有者」），不使用「オーナー」。',
    usageNoteJa: 'チームおよびイベントの最高権限ロール。「オーナー」ではなく「所有者」（元所有者）に統一。',
    translations: { en: 'Owner' }, usageNoteEn: 'Highest role in a team or event. After a transfer, the earlier holder is the "former owner".',
  },
  {
    key: 'workspace.admin', zhCN: '管理者', ja: '管理者', reading: 'かんりしゃ', domain: 'workspace',
    usageNote: '具备团队或活动配置管理权限的成员角色。',
    usageNoteJa: 'チームやイベントの設定・メンバー管理を行えるロール。',
    translations: { en: 'Admin' }, usageNoteEn: 'Role that can manage team or event settings and members. Use "admin" rather than "manager" or "administrator".',
  },
  {
    key: 'workspace.member', zhCN: '一般成员', ja: 'メンバー', reading: 'メンバー', domain: 'workspace',
    usageNote: '常规现场参与成员角色，界面标签与权限说明统一简称为「メンバー」。',
    usageNoteJa: '通常の参加メンバー。ロール表示や説明文では「メンバー」に統一。',
    translations: { en: 'Member' }, usageNoteEn: 'Standard role for people taking part on site. Use "Member" for both role labels and permission notes.',
  },
  {
    key: 'workspace.banner', zhCN: '横幅封面', ja: 'Banner', reading: 'バナー', domain: 'workspace',
    usageNote: '团队门面与活动卡片的 16:9 / 9:16 视觉封面，日文界面统一写作「Banner」。',
    usageNoteJa: 'チームやイベントの 16:9・9:16 カバー画像。UI表記は「Banner」に統一。',
    translations: { en: 'Banner' }, usageNoteEn: 'Cover image for team pages and event cards, cropped to 16:9 and 9:16.',
  },
  {
    key: 'workspace.closed', zhCN: '活动结束', ja: '終了', reading: 'しゅうりょう', domain: 'workspace',
    usageNote: '活动生命周期已结束的状态徽章统一用「終了」；有效期规则「直到活动结束」写作「イベント終了まで」。',
    usageNoteJa: 'イベントのステータス表示は簡潔に「終了」に統一（有効期限ルールは「イベント終了まで」）。',
    translations: { en: 'Ended' }, usageNoteEn: 'Status badge for an event that is over. The matching expiry rule reads "Until event ends".',
  },
  {
    key: 'workspace.archived', zhCN: '已归档', ja: 'アーカイブ', reading: 'アーカイブ', domain: 'workspace',
    usageNote: '活动或聊天室归档状态，徽章与菜单统一用「アーカイブ」。',
    usageNoteJa: 'イベントやチャットルームの保管状態。バッジ・見出しとも「アーカイブ」に統一。',
    translations: { en: 'Archived' }, usageNoteEn: 'Status of an event or chat room that has been put away. Use "Archived" for badges and headings, "Archive" for the action.',
  },
  {
    key: 'workspace.portal', zhCN: '客户分享', ja: '依頼者ポータル', reading: 'いらいしゃポータル', domain: 'workspace',
    usageNote: '客户免登录自助管理入口与管理端页面名称，全站导航与任务管理按钮统一称「依頼者ポータル」。',
    usageNoteJa: 'ログイン不要の依頼者向けページおよび管理画面の名称。全画面で「依頼者ポータル」に統一。',
    translations: { en: 'Client Portal' }, usageNoteEn: 'The page clients open from their own link, with no sign-in, and the admin screen that manages those links. Use the same name in navigation and task management.',
  },
  {
    key: 'workspace.defaultRule', zhCN: '跟随活动默认', ja: '既定ルール', reading: 'きていルール', domain: 'workspace',
    usageNote: '客户分享子链接／公开招单继承活动默认配置时，徽章与选项统一简称为「既定ルール」。',
    usageNoteJa: 'イベントの共通設定を引き継ぐ選択肢・バッジは「既定ルール」に統一。',
    translations: { en: 'Default Rule' }, usageNoteEn: 'Badge and option for client links and public request forms that inherit the event-wide settings.',
  },
  {
    key: 'workspace.checkpoint', zhCN: '手动检查点', ja: 'チェックポイント', reading: 'チェックポイント', domain: 'workspace',
    usageNote: '任务管理中手动保存的本地快照与差异比对节点。',
    usageNoteJa: 'タスク管理で任意の時点の状態を保存・差分比較するローカルスナップショット。',
    translations: { en: 'Checkpoint' }, usageNoteEn: 'A local snapshot saved by hand in task management, used to compare changes since that point. It is not a cloud backup.',
  },
  {
    key: 'workspace.doubleTap', zhCN: '双击', ja: 'ダブル', reading: 'ダブル', domain: 'workspace',
    usageNote: '手机手势配置分段控件中简写为「ダブル」（与「タップ」「長押し」并列，避免窄屏换行）。',
    usageNoteJa: 'スマホのジェスチャー設定では「タップ／ダブル／長押し」として「ダブル」に短縮。',
    translations: { en: 'Double' }, usageNoteEn: 'Short for "double tap" in the phone gesture control, next to "Tap" and "Hold", so the row stays on one line.',
  },
];

export const DOUJIN_GLOSSARY_BY_KEY: ReadonlyMap<string, DoujinGlossaryEntry> = new Map(
  DOUJIN_GLOSSARY.map(entry => [entry.key, entry] as const),
);

export function lookupGlossaryTerm(key: string): DoujinGlossaryEntry | undefined {
  return DOUJIN_GLOSSARY_BY_KEY.get(key);
}
