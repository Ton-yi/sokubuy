import { createDefaultDualBannerCrop } from './ux-lab-crop.ts';
import { createUxLabFixtureEvents, FIXTURE_SOURCE_IMAGE_SIZE } from './ux-lab-fixture-events.ts';
import type {
  UxLabEvent,
  UxLabFolder,
  UxLabPersonalNote,
  UxLabTeam,
  UxLabTeamGalleryItem,
} from './ux-lab-types.ts';

export { FIXTURE_SOURCE_IMAGE_SIZE };

export interface UxLabInitialState {
  teams: UxLabTeam[];
  events: UxLabEvent[];
  folders: UxLabFolder[];
  notesByEventId: Record<string, UxLabPersonalNote>;
}

export const SAMPLE_GALLERY_TEMPLATES: readonly Omit<UxLabTeamGalleryItem, 'id'>[] = [
  {
    titleZh: '东京国际展示场 东馆集合点',
    titleJa: 'ビッグサイト東棟 集合ポイント',
    captionZh: '早班入场前核对路线图与备用电池',
    captionJa: '開場前の動線確認とモバイルバッテリー共有',
    palette: 'pine',
    motif: 'comiket',
  },
  {
    titleZh: '壁摊分流接力实录',
    titleJa: '壁サークル分担リレー記録',
    captionZh: '双人接力同步标记滞后与排队进展',
    captionJa: '2名連携で並び中・後回しをリアルタイム共有',
    palette: 'sky',
    motif: 'comitia',
  },
  {
    titleZh: '现场品书识图入单样本',
    titleJa: 'お品書き読み取り入力サンプル',
    captionZh: '开场前 10 分钟补录临时新刊套装',
    captionJa: '開場10分前の追加新刊セット登録',
    palette: 'indigo',
    motif: 'vocalo',
  },
  {
    titleZh: '日终对账与按日冻结归档',
    titleJa: '日別精算・照合アーカイブ',
    captionZh: '少货分配与差价核对一次完成',
    captionJa: '不足分の割り当てと現地価格差を一括照合',
    palette: 'terracotta',
    motif: 'music',
  },
];

function makeDefaultCrop() {
  return createDefaultDualBannerCrop(FIXTURE_SOURCE_IMAGE_SIZE);
}

export function createUxLabInitialState(): UxLabInitialState {
  const teams: UxLabTeam[] = [
    {
      id: 'team-bay-runners',
      name: '東京湾岸買い出し隊',
      shortCode: 'WGN',
      role: 'owner',
      memberCount: 12,
      activeEventCount: 2,
      totalEventCount: 7,
      palette: 'pine',
      motif: 'comiket',
      iconInitial: '湾',
      summaryZh: '常驻有明与东京国际展示场的大型即卖会主力跑摊团队，覆盖冬夏 Comiket 与例大祭。',
      summaryJa: '有明・ビッグサイト常駐の大型即売会メイン買い出しチーム。冬夏コミケ・例大祭に対応。',
      bioMarkdownZh: [
        '### 团队简介',
        '专注 **コミックマーケット（夏／冬コミ）** 与大型东方同人展的多展厅并行跑摊。',
        '- 东馆／西馆／南馆分组配置，实时同步 `並び中` 与 `後回し`',
        '- 当晚完成 [照合・精算](https://s.bbeday.cc/) 并冻结账目版本',
        '> 新成员请先确认会场动线与备用网络方案。',
      ].join('\n'),
      bioMarkdownJa: [
        '### チーム概要',
        '**コミックマーケット（夏・冬コミ）** や大型即売会の複数ホール同時買い回りを担当。',
        '- 東・西・南ホール別に担当配置し、`並び中`・`後回し` を即時共有',
        '- 当日夜に [照合・精算](https://s.bbeday.cc/) を完了し日別確定',
        '> 初参加の方は事前に配置図と予備回線をご確認ください。',
      ].join('\n'),
      gallery: [
        { id: 'gal-bay-1', ...SAMPLE_GALLERY_TEMPLATES[0] },
        { id: 'gal-bay-2', ...SAMPLE_GALLERY_TEMPLATES[1] },
        { id: 'gal-bay-3', ...SAMPLE_GALLERY_TEMPLATES[3] },
        {
          id: 'gal-bay-4',
          titleZh: '东7通道应急补给站',
          titleJa: '東7通路 補給・引き渡し拠点',
          captionZh: '中午前分批交接重物同人志',
          captionJa: '昼前の重荷引き渡しと進捗共有',
          palette: 'pine',
          motif: 'shrine',
        },
        {
          id: 'gal-bay-5',
          titleZh: '冬コミ防寒装备清单',
          titleJa: '冬コミ防寒装備チェックリスト',
          captionZh: '早班排队必备暖贴与折叠凳',
          captionJa: '始発待機向けのカイロ・折りたたみ椅子メモ',
          palette: 'indigo',
          motif: 'grid',
        },
      ],
      bannerCrop: makeDefaultCrop(),
    },
    {
      id: 'team-kanto-indie',
      name: '関東コミティア同好会',
      shortCode: 'CMT',
      role: 'manager',
      memberCount: 8,
      activeEventCount: 1,
      totalEventCount: 5,
      palette: 'sky',
      motif: 'comitia',
      iconInitial: '関',
      summaryZh: '专注 COMITIA 原创志与画集代购协作，重视新刊品书收录与细致装袋保护。',
      summaryJa: 'COMITIA の一次創作同人誌・画集を中心に協力する買い出しグループ。',
      bioMarkdownZh: [
        '### 一次创作志协作规范',
        '- 优先保障 **画集／硬壳本** 的防折保护袋',
        '- 开场前集中导入新刊お品書き，核对 `取り置き` 编号',
      ].join('\n'),
      bioMarkdownJa: [
        '### 一次創作サークル買い回り方針',
        '- **画集・ハードカバー本** の折れ防止ケースを優先携帯',
        '- 開場前にお品書きを一括登録し、`取り置き` 番号を照合',
      ].join('\n'),
      gallery: [
        { id: 'gal-kanto-1', ...SAMPLE_GALLERY_TEMPLATES[1] },
        { id: 'gal-kanto-2', ...SAMPLE_GALLERY_TEMPLATES[2] },
        { id: 'gal-kanto-3', ...SAMPLE_GALLERY_TEMPLATES[3] },
      ],
      bannerCrop: makeDefaultCrop(),
    },
    {
      id: 'team-vocalo-sync',
      name: 'ボカロ系即売会班',
      shortCode: 'VCL',
      role: 'member',
      memberCount: 15,
      activeEventCount: 2,
      totalEventCount: 4,
      palette: 'indigo',
      motif: 'vocalo',
      iconInitial: '音',
      summaryZh: '覆盖ボーカロイドマスター与超会议同人区，重点跟进限定 CD 与签绘色纸排程。',
      summaryJa: 'ボーカロイドマスター中心の音系同人班。限定CD・サイン色紙の巡回に対応。',
      bioMarkdownZh: '专注 **ボマス** 现场同人 CD、亚克力立牌与签名滞后协同。',
      bioMarkdownJa: '**ボマス** での同人CD・グッズ・サイン後回し連携に特化したチームです。',
      gallery: [
        { id: 'gal-vcl-1', ...SAMPLE_GALLERY_TEMPLATES[2] },
        { id: 'gal-vcl-2', ...SAMPLE_GALLERY_TEMPLATES[3] },
      ],
      bannerCrop: makeDefaultCrop(),
    },
    {
      id: 'team-m3-guest',
      name: '音系M3臨時支援班',
      shortCode: 'M3G',
      role: 'guest',
      memberCount: 6,
      activeEventCount: 1,
      totalEventCount: 1,
      palette: 'terracotta',
      motif: 'music',
      iconInitial: 'M3',
      summaryZh: '以单场嘉宾身份临时支援 TRC 流通中心 M3 音系展会，专注第一展示场试听摊。',
      summaryJa: 'TRC開催のM3音系即売会に単発ゲスト参加。第一展示場中心に支援。',
      bioMarkdownZh: '单场受邀支援 **M3-2026秋** 第一展示场与第二展示场 A–F 区。',
      bioMarkdownJa: '**M3-2026秋** 第一・第二展示場への単発ゲスト支援スペースです。',
      gallery: [{ id: 'gal-m3-1', ...SAMPLE_GALLERY_TEMPLATES[3] }],
      bannerCrop: makeDefaultCrop(),
    },
  ];

  const folders: UxLabFolder[] = [
    {
      id: 'fld-team-bay-comiket', scope: 'team', teamId: 'team-bay-runners',
      name: 'コミケ系列（C104–C109）', colorTone: 'pine', icon: { kind: 'latin', badgeText: 'CMK' }, parentId: null,
      eventIds: ['evt-c109', 'evt-c108', 'evt-c107', 'evt-c106', 'evt-c105', 'evt-c104'],
      createdAt: '2025-01-01T00:00:00.000Z',
    },
    {
      id: 'fld-team-kanto-ct', scope: 'team', teamId: 'team-kanto-indie',
      name: 'コミティア主力档', colorTone: 'sky', icon: { kind: 'artbook' }, parentId: null,
      eventIds: ['evt-ct158', 'evt-ct156', 'evt-ct154', 'evt-ct151'],
      createdAt: '2025-01-01T00:00:00.000Z',
    },
    {
      id: 'fld-team-vocalo-main', scope: 'team', teamId: 'team-vocalo-sync',
      name: 'ボマス常设合集', colorTone: 'violet', icon: { kind: 'kana', badgeText: 'ボ' }, parentId: null,
      eventIds: ['evt-vm63', 'evt-vm61', 'evt-vm59'],
      createdAt: '2025-01-01T00:00:00.000Z',
    },
    {
      id: 'fld-pers-major', scope: 'personal', name: '大型综合即卖会', colorTone: 'sakura', icon: { kind: 'torii' },
      parentId: null, eventIds: ['evt-reitaisai23'],
      createdAt: '2025-01-01T00:00:00.000Z',
    },
    {
      id: 'fld-pers-comiket', scope: 'personal', name: 'コミケ历代', colorTone: 'jade', icon: { kind: 'latin', badgeText: 'C10' },
      parentId: 'fld-pers-major',
      eventIds: ['evt-c109', 'evt-c108', 'evt-c107', 'evt-c106', 'evt-c105', 'evt-c104'],
      createdAt: '2025-01-02T00:00:00.000Z',
    },
    {
      id: 'fld-pers-comitia', scope: 'personal', name: 'コミティア巡回', colorTone: 'amber', icon: { kind: 'artbook' },
      parentId: null, eventIds: ['evt-ct158', 'evt-ct156', 'evt-ct154', 'evt-ct151'],
      createdAt: '2025-01-03T00:00:00.000Z',
    },
    {
      id: 'fld-pers-audio', scope: 'personal', name: '音系・ボカロ', colorTone: 'indigo', icon: { kind: 'music' },
      parentId: null, eventIds: ['evt-vm63', 'evt-vm61', 'evt-vm59'],
      createdAt: '2025-01-04T00:00:00.000Z',
    },
  ];

  const notesByEventId: Record<string, UxLabPersonalNote> = {
    'evt-c109': {
      eventId: 'evt-c109',
      markdown: [
        '### 冬コミ个人备忘',
        '- 07:30 国际展示场站北口集合，先换 **1,000円** 与 **500円** 零钱',
        '- 东1壁摊完成后立即在 [WebCatalog](https://webcatalog.circle.ms/) 勾选剩余清单',
        '> 下午 14:00 东7通道交接重物新刊袋',
      ].join('\n'),
      images: [
        { id: 'note-img-c109-1', palette: 'pine', motif: 'comiket', caption: '东馆集合点示意' },
        { id: 'note-img-c109-2', palette: 'sky', motif: 'grid', caption: '零钱与路线备忘卡' },
      ],
      updatedAt: '2026-12-15T10:00:00.000Z',
    },
    'evt-ct158': {
      eventId: 'evt-ct158',
      markdown: 'https://www.comitia.co.jp/',
      images: [],
      updatedAt: '2026-11-18T09:00:00.000Z',
    },
    'evt-vm63': {
      eventId: 'evt-vm63',
      markdown: '官网目录 https://ketto.com/tvm/ 记得提前核对试听机与零钱。',
      images: [],
      updatedAt: '2026-11-10T12:30:00.000Z',
    },
    'evt-m3-2026a': {
      eventId: 'evt-m3-2026a',
      markdown: 'https://www.m3net.jp/',
      images: [],
      updatedAt: '2026-10-20T08:15:00.000Z',
    },
  };

  return { teams, events: createUxLabFixtureEvents(), folders, notesByEventId };
}
