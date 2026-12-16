/**
 * 同人即売会 中日标准术语对照（ソクバイ i18n 词库基准）
 *
 * - 日文译稿（login-ja / showcase-ja 及后续门户、现场文案）一律以此表为准，
 *   不另造直译词。新增词条时保持 `domain.camelCase` 形式的 key 不变，
 *   已发布的 key 不改名，只补充或修订释义。
 * - 本模块只供门户／介绍页与译稿审校使用，不得被 #field 入口或
 *   `src/i18n/index.ts` 静态引入。
 */

export type GlossaryDomain = 'catalog' | 'venue' | 'purchase' | 'deferral' | 'collaboration' | 'settlement';

export type DoujinGlossaryEntry = {
  readonly key: string;
  readonly zhCN: string;
  readonly ja: string;
  readonly reading: string;
  readonly domain: GlossaryDomain;
  readonly usageNote: string;
};

export const DOUJIN_GLOSSARY: readonly DoujinGlossaryEntry[] = [
  /* ---------------------------------------------------------------- catalog */
  {
    key: 'catalog.menu', zhCN: '品书', ja: 'お品書き', reading: 'おしながき', domain: 'catalog',
    usageNote: '社团公开的頒布物一览图／清单。「品书识图」译作「お品書き読み取り」，不要写成「メニュー」或「カタログ」（カタログ专指主办方场刊）。',
  },
  {
    key: 'catalog.circleName', zhCN: '社团名', ja: 'サークル名', reading: 'サークルめい', domain: 'catalog',
    usageNote: '摊主（社团）的名称。个人摊也称サークル；作者个人名另用「作家名」或「ペンネーム」。',
  },
  {
    key: 'catalog.newAndBack', zhCN: '新刊・旧刊', ja: '既刊・新刊', reading: 'きかん・しんかん', domain: 'catalog',
    usageNote: '本场首发为「新刊」，往期作品为「既刊」。界面标签分开使用，列举时按现场习惯写「新刊・既刊」亦可。',
  },
  {
    key: 'catalog.item', zhCN: '摊位商品', ja: '頒布物', reading: 'はんぷぶつ', domain: 'catalog',
    usageNote: '同人场合称「頒布」而非「販売」。泛指本、周边、CD 等；单件可简称「アイテム」，但正式文案优先「頒布物」。',
  },
  {
    key: 'catalog.price', zhCN: '頒布价', ja: '頒布価格', reading: 'はんぷかかく', domain: 'catalog',
    usageNote: '社团标示的价格。表格列头可缩为「頒布価格」或「価格」，避免「販売価格」「定価」。',
  },
  /* ------------------------------------------------------------------ venue */
  {
    key: 'venue.space', zhCN: '摊位', ja: 'スペース', reading: 'スペース', domain: 'venue',
    usageNote: '会场内分配给社团的桌位。不要译作「ブース」（企业展区用语）。',
  },
  {
    key: 'venue.halfSpace', zhCN: 'a / b 半摊', ja: '半スペース（a/b）', reading: 'はんスペース', domain: 'venue',
    usageNote: '一张桌分为 a、b 两个半格，编号如「A-01a」。地图图例可简写「a / b」。',
  },
  {
    key: 'venue.mergedSpace', zhCN: '合摊', ja: '合体スペース', reading: 'がったいスペース', domain: 'venue',
    usageNote: '相邻多个スペース由同一社团或合作社团共用，编号如「A-02ab」。图例可简写「合体」。',
  },
  {
    key: 'venue.spaceNumber', zhCN: '摊位编号', ja: '配置番号', reading: 'はいちばんごう', domain: 'venue',
    usageNote: '「東1ホール A-01a」式的完整编号。说明文中可称「スペース番号」，表格列头用「配置」。',
  },
  {
    key: 'venue.hall', zhCN: '展厅', ja: 'ホール', reading: 'ホール', domain: 'venue',
    usageNote: '直接沿用会场名称，如「東1ホール」「西2ホール」。不翻作「展示ホール」。',
  },
  {
    key: 'venue.layoutMap', zhCN: '摊位地图', ja: '配置図', reading: 'はいちず', domain: 'venue',
    usageNote: '主办方公布的サークル配置图。ソクバイ内的可编辑地图称「マップテンプレート」，发布版本称「配置図」。',
  },
  {
    key: 'venue.wallCircle', zhCN: '壁摊（大手）', ja: '壁サークル', reading: 'かべサークル', domain: 'venue',
    usageNote: '沿会场墙面配置的人气社团，通常需要外排长列。シャッター前同理。',
  },
  {
    key: 'venue.route', zhCN: '路线', ja: '動線・ルート', reading: 'どうせん・ルート', domain: 'venue',
    usageNote: '跑摊顺序称「ルート」；会场人流方向称「動線」。按钮用「ルート」，说明文可并用。',
  },
  /* --------------------------------------------------------------- purchase */
  {
    key: 'purchase.rounds', zhCN: '跑摊', ja: '買い回り', reading: 'かいまわり', domain: 'purchase',
    usageNote: '按清单在会场内依次购买。负责人称「買い出し担当」；口语「買い回り」比「巡回」更地道。',
  },
  {
    key: 'purchase.queue', zhCN: '排队中', ja: '並び中', reading: 'ならびちゅう', domain: 'purchase',
    usageNote: '执行状态之一。队列本身称「列」或「待機列」；状态标签用「並び中」。',
  },
  {
    key: 'purchase.done', zhCN: '已购', ja: '購入済み', reading: 'こうにゅうずみ', domain: 'purchase',
    usageNote: '购买结果。图例可缩为「購入済」。',
  },
  {
    key: 'purchase.partial', zhCN: '部分买到', ja: '一部購入', reading: 'いちぶこうにゅう', domain: 'purchase',
    usageNote: '购买结果：清单中只买到一部分（限购、少货）。不足部分进入「不足分の割り当て」。',
  },
  {
    key: 'purchase.soldOut', zhCN: '完售', ja: '完売', reading: 'かんばい', domain: 'purchase',
    usageNote: '社团已售罄。与「頒布終了」同义；结果标签统一用「完売」。',
  },
  {
    key: 'purchase.signature', zhCN: '签绘・色纸', ja: 'サイン・色紙', reading: 'サイン・しきし', domain: 'purchase',
    usageNote: '现场签名、色纸等特殊请求。是否可行取决于社团，界面只记录请求，不承诺结果。',
  },
  {
    key: 'purchase.hold', zhCN: '预留', ja: '取り置き', reading: 'とりおき', domain: 'purchase',
    usageNote: '社团事先为特定人保留的頒布物。与客户在ソクバイ内的「依頼」不同。',
  },
  /* --------------------------------------------------------------- deferral */
  {
    key: 'deferral.later', zhCN: '滞后（稍后再买）', ja: '後回し', reading: 'あとまわし', domain: 'deferral',
    usageNote: '列太长、尚未开摊或等签绘时暂缓，路线照常前进。按钮用「後回し」，取消用「後回しを解除」。',
  },
  {
    key: 'deferral.revisit', zhCN: '回访', ja: '再訪', reading: 'さいほう', domain: 'deferral',
    usageNote: '对已後回し的スペース再次前往。提醒文案如「再訪の時間です」。',
  },
  /* ---------------------------------------------------------- collaboration */
  {
    key: 'collaboration.passphrase', zhCN: '合言葉', ja: '合言葉', reading: 'あいことば', domain: 'collaboration',
    usageNote: '加入团队、活动或访问空间用的口令。中日文同形，界面不另加引号。',
  },
  {
    key: 'collaboration.proxy', zhCN: '委托代购', ja: '委託・代行', reading: 'いたく・だいこう', domain: 'collaboration',
    usageNote: '受他人委托代为购买称「買い出し代行」。注意同人语境中「委託」也指社团寄售他人作品，需结合上下文。',
  },
  {
    key: 'collaboration.runner', zhCN: '跑摊人', ja: '買い出し担当', reading: 'かいだしたんとう', domain: 'collaboration',
    usageNote: '在现场实际购买的成员（购买人）。录入人另称「記録担当」。',
  },
  {
    key: 'collaboration.client', zhCN: '客户', ja: '依頼者', reading: 'いらいしゃ', domain: 'collaboration',
    usageNote: '委托代购的一方。对客户本人的文案用「ご依頼者様」或「お客様」，团队内部列表用「依頼者」。',
  },
  /* ------------------------------------------------------------- settlement */
  {
    key: 'settlement.reconcile', zhCN: '对照结算', ja: '照合・精算', reading: 'しょうごう・せいさん', domain: 'settlement',
    usageNote: '核对原需与实购（照合）后结清金额（精算）。导航标签可缩为「精算」。',
  },
  {
    key: 'settlement.shortage', zhCN: '少货分配', ja: '不足分の割り当て', reading: 'ふそくぶんのわりあて', domain: 'settlement',
    usageNote: '实购少于需求时，逐件决定归属的依頼者。短标签用「割り当て待ち」。',
  },
  {
    key: 'settlement.freeze', zhCN: '按日冻结', ja: '日別確定', reading: 'ひべつかくてい', domain: 'settlement',
    usageNote: '按活动日确定精算版本，确定后不再改写。补正另建新版本，称「補正」。',
  },
];

export const DOUJIN_GLOSSARY_BY_KEY: ReadonlyMap<string, DoujinGlossaryEntry> = new Map(
  DOUJIN_GLOSSARY.map(entry => [entry.key, entry] as const),
);

export function lookupGlossaryTerm(key: string): DoujinGlossaryEntry | undefined {
  return DOUJIN_GLOSSARY_BY_KEY.get(key);
}
