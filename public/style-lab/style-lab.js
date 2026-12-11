(() => {
  'use strict';

  const STORAGE_KEY = 'sokubuy-style-lab-prefs.v1';
  const yenFmt = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });

  const esc = (value) =>
    String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const formatYen = (amount) => (amount == null ? '價格待定' : yenFmt.format(amount));
  const formatSignedYen = (amount) => {
    if (amount === 0) return '±¥0';
    return (amount > 0 ? '+' : '-') + yenFmt.format(Math.abs(amount));
  };

  /* ------------------------------------------------------------------------
     Crisp Inline SVG Icons (Lucide-aligned 1.85px stroke)
     ------------------------------------------------------------------------ */
  const icon = (name, size = 16) => {
    const paths = {
      menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
      panelLeft: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
      chevronDown: '<path d="m6 9 6 6 6-6"/>',
      chevronRight: '<path d="m9 18 6-6-6-6"/>',
      zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
      listTodo: '<rect x="3" y="5" width="6" height="6" rx="1"/><path d="m3 17 2 2 4-4M13 6h8M13 12h8M13 18h8"/>',
      receipt: '<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 17.5v-11"/>',
      map: '<path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z"/><path d="M15 5.764v15M9 3.236v15"/>',
      fileInput: '<path d="M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M2 15h10M9 18l3-3-3-3"/>',
      users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
      calendar: '<path d="M8 2v4M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
      search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
      check: '<path d="M20 6 9 17l-5-5"/>',
      minus: '<path d="M5 12h14"/>',
      plus: '<path d="M5 12h14M12 5v14"/>',
      x: '<path d="M18 6 6 18M6 6l12 12"/>',
      clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
      chat: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
      sliders: '<line x1="4" x2="4" y1="21" y2="14"/><line x1="4" x2="4" y1="10" y2="3"/><line x1="12" x2="12" y1="21" y2="12"/><line x1="12" x2="12" y1="8" y2="3"/><line x1="20" x2="20" y1="21" y2="16"/><line x1="20" x2="20" y1="12" y2="3"/><line x1="2" x2="6" y1="14" y2="14"/><line x1="10" x2="14" y1="8" y2="8"/><line x1="18" x2="22" y1="16" y2="16"/>',
      pin: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
      route: '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
      smartphone: '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
      user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
      building: '<rect width="16" height="20" x="4" y="2" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M16 6h.01M12 6h.01M12 10h.01M12 14h.01M16 10h.01M16 14h.01M8 10h.01M8 14h.01"/>',
      alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4M12 17h.01"/>',
      arrowRight: '<path d="M5 12h14M12 5l7 7-7 7"/>',
      shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
      key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3"/>',
      camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
    };
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || ''}</svg>`;
  };

  /* ------------------------------------------------------------------------
     Bespoke Japanese Doujin / Catalog / Booth Sign SVG Previews
     ------------------------------------------------------------------------ */
  function createArtworkSvg(art, large = false) {
    const w = large ? 380 : 120;
    const h = large ? 190 : 120;
    const palettes = {
      night: ['#1a2e3b', '#2c4c5e', '#d7e6c4', '#f2efe6'],
      sea: ['#1e3e49', '#3f6d7d', '#c7e3ee', '#f6f8fa'],
      amber: ['#4a3122', '#7a5238', '#f0cf97', '#faf5ec'],
      indigo: ['#222546', '#3e4478', '#c8ceff', '#f3f4fa'],
      pine: ['#1f463d', '#376b5e', '#d0ed92', '#f6f3eb'],
      crimson: ['#4a232b', '#7d3a46', '#f7c5be', '#fbf4f3'],
    };
    const [bg1, bg2, hi, paper] = palettes[art.palette] || palettes.pine;

    if (art.kind === 'menu') {
      return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
        <rect width="${w}" height="${h}" fill="${paper}"/>
        <rect width="${w}" height="${large ? 44 : 28}" fill="${bg1}"/>
        <text x="${large ? 18 : 10}" y="${large ? 27 : 18}" fill="${paper}" font-family="sans-serif" font-weight="700" font-size="${large ? 14 : 9}">お品書き · ${esc(art.code)}</text>
        <rect x="${large ? 18 : 10}" y="${large ? 60 : 38}" width="${large ? 105 : 42}" height="${large ? 108 : 58}" rx="6" fill="${bg2}"/>
        <circle cx="${large ? 70 : 31}" cy="${large ? 104 : 62}" r="${large ? 22 : 11}" fill="${hi}" opacity="0.85"/>
        <rect x="${large ? 138 : 60}" y="${large ? 64 : 40}" width="${large ? 180 : 48}" height="${large ? 12 : 8}" rx="4" fill="${bg1}" opacity="0.82"/>
        <rect x="${large ? 138 : 60}" y="${large ? 86 : 54}" width="${large ? 140 : 38}" height="${large ? 9 : 6}" rx="3" fill="${bg2}" opacity="0.45"/>
        <rect x="${large ? 138 : 60}" y="${large ? 112 : 68}" width="${large ? 164 : 44}" height="${large ? 11 : 7}" rx="3" fill="${bg1}" opacity="0.72"/>
        <rect x="${large ? 138 : 60}" y="${large ? 134 : 82}" width="${large ? 96 : 34}" height="${large ? 22 : 12}" rx="6" fill="${hi}"/>
        ${large ? `<text x="150" y="149" fill="${bg1}" font-family="monospace" font-weight="700" font-size="12">${esc(art.priceText || '¥1,800')}</text>` : ''}
      </svg>`;
    }

    if (art.kind === 'booth') {
      return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
        <rect width="${w}" height="${h}" fill="${bg1}"/>
        <rect x="${large ? 20 : 10}" y="${large ? 22 : 12}" width="${w - (large ? 40 : 20)}" height="${h - (large ? 44 : 24)}" rx="10" fill="none" stroke="${hi}" stroke-width="2" stroke-dasharray="5 4" opacity="0.65"/>
        <rect x="${large ? 36 : 16}" y="${large ? 40 : 24}" width="${large ? 110 : 54}" height="${large ? 24 : 16}" rx="6" fill="${hi}"/>
        <text x="${large ? 48 : 22}" y="${large ? 56 : 35}" fill="${bg1}" font-family="monospace" font-weight="800" font-size="${large ? 13 : 9}">${esc(art.code)}</text>
        <text x="${large ? 36 : 16}" y="${large ? 102 : 64}" fill="${paper}" font-family="sans-serif" font-weight="700" font-size="${large ? 22 : 12}">${esc(art.title)}</text>
        <text x="${large ? 36 : 16}" y="${large ? 132 : 84}" fill="${hi}" font-family="sans-serif" font-size="${large ? 12 : 8}" opacity="0.85">${esc(art.sub || 'サークルスペース目印')}</text>
      </svg>`;
    }

    // Default: editorial Japanese doujin cover
    return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="g-${esc(art.id)}-${large ? 'l' : 's'}" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${bg1}"/>
          <stop offset="100%" stop-color="${bg2}"/>
        </linearGradient>
      </defs>
      <rect width="${w}" height="${h}" fill="url(#g-${esc(art.id)}-${large ? 'l' : 's'})"/>
      <circle cx="${large ? 295 : 88}" cy="${large ? 58 : 34}" r="${large ? 54 : 24}" fill="${hi}" opacity="0.22"/>
      <circle cx="${large ? 295 : 88}" cy="${large ? 58 : 34}" r="${large ? 24 : 11}" fill="${hi}" opacity="0.72"/>
      <path d="M0 ${h * 0.72} Q ${w * 0.35} ${h * 0.56}, ${w * 0.68} ${h * 0.74} T ${w} ${h * 0.66} L ${w} ${h} L 0 ${h} Z" fill="${paper}" opacity="0.14"/>
      <text x="${large ? 24 : 10}" y="${large ? 44 : 26}" fill="${hi}" font-family="monospace" font-weight="700" font-size="${large ? 11 : 8}" letter-spacing="1.2">${esc(art.code)}</text>
      <text x="${large ? 24 : 10}" y="${large ? 96 : 64}" fill="${paper}" font-family="sans-serif" font-weight="700" font-size="${large ? 24 : 13}">${esc(art.title)}</text>
      <text x="${large ? 24 : 10}" y="${large ? 124 : 84}" fill="${paper}" opacity="0.78" font-family="sans-serif" font-size="${large ? 12 : 8}">${esc(art.sub || '会場限定特典版')}</text>
      <rect x="${large ? 24 : 10}" y="${large ? 148 : 96}" width="${large ? 76 : 40}" height="${large ? 18 : 11}" rx="4" fill="${hi}" opacity="0.9"/>
      <text x="${large ? 32 : 14}" y="${large ? 160 : 104}" fill="${bg1}" font-family="sans-serif" font-weight="700" font-size="${large ? 10 : 7}">${esc(art.badge || '新刊')}</text>
    </svg>`;
  }

  /* ------------------------------------------------------------------------
     Variant & Theme Metadata (Shown in Spec Drawer & Mobile Toggle Summary)
     ------------------------------------------------------------------------ */
  const VARIANT_META = {
    a: {
      code: 'A',
      name: '清透精密 · Crisp Glass',
      ratio: '65% HeroUI / 35% M3E',
      desc: '偏 HeroUI 現代精緻工具質感：細膩 1px 銳利邊線、頂欄與抽屜毛玻璃清透度、高光頂緣與較緊湊的圓角（10–14px），資訊密度最高且結構精準。',
      specs: ['圓角 10–14px', '1px 精細框線', '毛玻璃頂欄／抽屜', '微高光分層陰影'],
    },
    b: {
      code: 'B',
      name: '溫潤層次 · Warm Tonal（推薦基準）',
      ratio: '50% HeroUI / 50% M3E',
      desc: 'HeroUI 與 Material 3 Expressive 均衡混血：以 M3E 溫潤和紙／炭墨表面階梯區分區塊層次，搭配膠囊化日期切換器、柔和陰影與清晰等寬數字對比。',
      specs: ['圓角 14–20px', 'M3E 表面階層為主', '膠囊分頁切換', '均衡留白與掃描節奏'],
    },
    c: {
      code: 'C',
      name: '表現柔塑 · Expressive Soft',
      ratio: '35% HeroUI / 65% M3E',
      desc: '偏 Material 3 Expressive 表現力：去邊框色塊容器、大弧度有機圓角（18–28px）、膠囊型「進入現場」醒目主鍵與更飽滿的單手觸控回饋。',
      specs: ['圓角 18–28px', '去框線純色階對比', '全膠囊主按鈕', '手機單手觸控強化'],
    },
  };

  const THEME_META = {
    pine: { label: '松綠', note: '呼應 icon.svg #1f463d', hue: '168°' },
    sky: { label: '晴空藍', note: '清爽現代日系交通藍', hue: '244°' },
    terracotta: { label: '暖陶', note: '備前燒與和紙溫潤感', hue: '38°' },
    indigo: { label: '靛藍', note: '藍染沉穩職人色調', hue: '268°' },
  };

  const MODE_META = {
    light: '淺色',
    dark: '深色',
    system: '系統',
  };

  /* ------------------------------------------------------------------------
     Authentic Sokubuy Multi-Event / Multi-Day Dataset
     ------------------------------------------------------------------------ */
  const DATA = {
    teams: [
      { id: 'team-hoshimi', name: '星見跑攤部', role: '管理者', members: 6, templates: 4, passphrase: '星見-冬2026' },
      { id: 'team-akiba', name: '秋葉原委託小隊', role: '一般成員', members: 4, templates: 2, passphrase: '秋葉原-快速組' },
    ],
    events: {
      c109: {
        id: 'c109',
        teamId: 'team-hoshimi',
        name: 'C109 冬コミ委託作戰',
        venue: '東京ビッグサイト',
        statusLabel: '進行中',
        days: [
          {
            id: 'd1',
            index: 1,
            label: '第 1 天',
            date: '12/29 (土)',
            hours: '10:30 – 16:00',
            halls: ['東１２３', '東４５６'],
            routeProgress: '4 / 6 攤',
            frozen: false,
            onlineRunners: ['桐生', '健太', '美咲', '千夏', '蓮'],
            tasks: [
              {
                id: 't-a07a-e123',
                hall: '東１２３',
                boothCode: 'A-07a',
                circle: '夜航社',
                priority: 'high',
                status: 'partial', // pending | partial | done | unavailable
                deferredLabel: null,
                assignees: ['健太', '美咲'],
                buyer: '健太',
                recorder: '桐生',
                needsAllocation: true,
                allocationResolved: false,
                allocation: [
                  { customer: '青禾', requested: 2, allocated: 1 },
                  { customer: '白桃', requested: 1, allocated: 1 },
                ],
                items: [
                  {
                    id: 'i1',
                    name: '新刊《夜航図鑑》会場特典版',
                    unit: '本',
                    origPrice: 1800,
                    fieldPrice: 2000,
                    origQty: 3,
                    fieldQty: 2,
                    note: '限購2本，現場改價 ¥2,000',
                  },
                  {
                    id: 'i2',
                    name: '夜航ポストカード B版',
                    unit: '張',
                    origPrice: 350,
                    fieldPrice: 350,
                    origQty: 1,
                    fieldQty: 1,
                    note: '',
                  },
                  {
                    id: 'i3',
                    name: '無料配布ペーパー',
                    unit: '份',
                    origPrice: 0,
                    fieldPrice: 0,
                    origQty: 1,
                    fieldQty: 1,
                    note: '僅領取免費配布',
                  },
                ],
                customerNotes: [
                  { customer: '青禾（2項）', text: '本攤位兩項需求統一裝入青禾袋，只買會場特典版；若每人限購請先記實購數並回報。' },
                  { customer: '白桃（1項）', text: '只買新刊一本，請保留透明外袋。若與其他客戶合併結帳請單列白桃的份數與金額。' },
                  { customer: '灯里（配布）', text: '僅領取免費活動配布卡，不代買同攤位付費品。' },
                ],
                thumb: { id: 'a07a', kind: 'cover', palette: 'night', code: 'A-07a', title: '夜航図鑑', sub: '会場特典版', badge: '品書' },
                gallery: [
                  { id: 'g1', kind: 'menu', palette: 'night', code: 'A-07a', title: '夜航社 お品書き', priceText: '¥1,800', caption: '品書圖 · 新刊與明信片' },
                  { id: 'g2', kind: 'cover', palette: 'night', code: 'A-07a', title: '夜航図鑑', sub: '特典燙金封面', badge: '特典', caption: '商品圖 · 会場特典封面' },
                  { id: 'g3', kind: 'booth', palette: 'pine', code: '東123 A-07a', title: '夜航社', sub: '壁面靠近 3 號出入口', caption: '攤位標牌示意' },
                ],
                comments: [
                  { author: '健太', time: '10:48', text: '現場每人限購 2 本，價格調整為 ¥2,000。已先買 2 本，@美咲 等等空檔幫我二排再補 1 本嗎？' },
                ],
              },
              {
                id: 't-a07b-e123',
                hall: '東１２３',
                boothCode: 'A-07b',
                circle: '凪ノ海文庫',
                priority: 'high',
                status: 'pending',
                deferredLabel: null,
                assignees: ['桐生'],
                buyer: null,
                recorder: null,
                needsAllocation: false,
                items: [
                  {
                    id: 'i4',
                    name: '折頁作品年表（2020–2026）',
                    unit: '份',
                    origPrice: null,
                    fieldPrice: null,
                    origQty: 1,
                    fieldQty: 1,
                    note: '價格待現場確認',
                  },
                  {
                    id: 'i5',
                    name: '短編集《潮汐の余白》',
                    unit: '本',
                    origPrice: 1200,
                    fieldPrice: 1200,
                    origQty: 2,
                    fieldQty: 2,
                    note: '',
                  },
                ],
                customerNotes: [
                  { customer: '雫音（2項）', text: '年表尚未公布售價，若超過 ¥1,500 請先在聊天室確認再買。' },
                ],
                thumb: { id: 'a07b', kind: 'cover', palette: 'sea', code: 'A-07b', title: '潮汐の余白', sub: '短編集', badge: '新刊' },
                gallery: [
                  { id: 'g4', kind: 'cover', palette: 'sea', code: 'A-07b', title: '潮汐の余白', sub: 'A5 / 68P', badge: '新刊', caption: '封面圖 · 潮汐の余白' },
                  { id: 'g5', kind: 'booth', palette: 'sea', code: '東123 A-07b', title: '凪ノ海文庫', sub: '緊鄰 A-07a 夜航社', caption: '攤位標牌' },
                ],
                comments: [],
              },
              {
                id: 't-b14-e123',
                hall: '東１２３',
                boothCode: 'B-14',
                circle: '港灯スタジオ',
                priority: 'normal',
                status: 'pending',
                deferredLabel: '11:30 返攤',
                assignees: ['千夏'],
                buyer: null,
                recorder: null,
                needsAllocation: false,
                items: [
                  { id: 'i6', name: '港灯アクリルスタンド（夜色）', unit: '件', origPrice: 1400, fieldPrice: 1400, origQty: 1, fieldQty: 1, note: '' },
                  { id: 'i7', name: '港灯記念缶バッジ 2入組', unit: '組', origPrice: 500, fieldPrice: 500, origQty: 2, fieldQty: 2, note: '' },
                ],
                customerNotes: [
                  { customer: '藍灣（2項）', text: '立牌與兩枚徽章可一起裝袋；此備註僅適用於 B-14。' },
                ],
                thumb: { id: 'b14', kind: 'menu', palette: 'amber', code: 'B-14', title: '港灯', priceText: '¥1,400', badge: '品書' },
                gallery: [
                  { id: 'g6', kind: 'menu', palette: 'amber', code: 'B-14', title: '港灯スタジオ', priceText: '¥1,400', caption: '品書圖 · 立牌與徽章' },
                ],
                comments: [
                  { author: '千夏', time: '10:52', text: '目前列隊約 40 分鐘，已設滯後至 11:30 返攤確認。' },
                ],
              },
              {
                id: 't-a07a-e456',
                hall: '東４５６',
                boothCode: 'A-07a',
                circle: '蒼月アトリエ',
                priority: 'normal',
                status: 'pending',
                deferredLabel: null,
                assignees: ['美咲', '蓮'],
                buyer: null,
                recorder: null,
                needsAllocation: false,
                items: [
                  { id: 'i8', name: 'イラスト集《蒼穹の記録》', unit: '本', origPrice: 2500, fieldPrice: 2500, origQty: 2, fieldQty: 2, note: '注意：與東123同號不同展廳' },
                ],
                customerNotes: [
                  { customer: '青禾（1項）', text: '這份是「東４５６」的同號攤位訂單，請與東１２３分別打包標記。' },
                ],
                thumb: { id: 'e456', kind: 'cover', palette: 'indigo', code: '東456 A-07a', title: '蒼穹の記録', sub: '全彩畫集', badge: '畫集' },
                gallery: [
                  { id: 'g7', kind: 'cover', palette: 'indigo', code: '東456 A-07a', title: '蒼穹の記録', sub: 'B5 Full Color', badge: '畫集', caption: '封面圖 · 蒼穹の記録' },
                  { id: 'g8', kind: 'booth', palette: 'indigo', code: '東456 A-07a', title: '蒼月アトリエ', sub: '東4 區入口左側', caption: '攤位標牌（東456）' },
                ],
                comments: [],
              },
              {
                id: 't-e28a-e456',
                hall: '東４５６',
                boothCode: 'E-28a',
                circle: '星屑レコーズ',
                priority: 'normal',
                status: 'done',
                deferredLabel: null,
                assignees: ['美咲'],
                buyer: '美咲',
                recorder: '桐生',
                needsAllocation: false,
                items: [
                  { id: 'i9', name: '新譜CD《星降る夜に》会場盤', unit: '張', origPrice: 2000, fieldPrice: 2000, origQty: 2, fieldQty: 2, note: '' },
                  { id: 'i10', name: '特典ホログラムステッカー', unit: '張', origPrice: 300, fieldPrice: 300, origQty: 2, fieldQty: 2, note: '' },
                ],
                customerNotes: [
                  { customer: '灯里（2項）', text: '兩套 CD 與貼紙分別核對外殼無裂痕，保留領收書。' },
                ],
                thumb: { id: 'e28a', kind: 'cover', palette: 'pine', code: 'E-28a', title: '星降る夜に', sub: '会場限定盤', badge: 'CD' },
                gallery: [
                  { id: 'g9', kind: 'cover', palette: 'pine', code: 'E-28a', title: '星降る夜に', sub: 'M3/C109 頒布', badge: 'CD', caption: 'CD 封面圖' },
                ],
                comments: [
                  { author: '美咲', time: '10:39', text: '已順利買齊 2 套，外殼檢查正常。' },
                ],
              },
              {
                id: 't-g31-e456',
                hall: '東４５６',
                boothCode: 'G-31',
                circle: '茜色ワークス',
                priority: 'low',
                status: 'unavailable',
                deferredLabel: null,
                assignees: ['蓮'],
                buyer: '蓮',
                recorder: '蓮',
                needsAllocation: false,
                boothExpense: 200,
                items: [
                  { id: 'i11', name: 'B2 限定タペストリー', unit: '幅', origPrice: 3500, fieldPrice: 3500, origQty: 1, fieldQty: 0, note: '10:45 已貼完售標示' },
                ],
                customerNotes: [
                  { customer: '白桃（1項）', text: '若掛軸完售，不需購買替代款式，直接標記無貨即可。' },
                ],
                thumb: { id: 'g31', kind: 'booth', palette: 'crimson', code: 'G-31', title: '茜色ワークス', sub: '完售確認', badge: '攤位' },
                gallery: [
                  { id: 'g10', kind: 'booth', palette: 'crimson', code: '東456 G-31', title: '茜色ワークス', sub: '10:45 現場完售牌', caption: '現場實拍紀錄' },
                ],
                comments: [
                  { author: '蓮', time: '10:46', text: '掛軸已完售，另記 ¥200 會場防雨袋費供對照。' },
                ],
              },
            ],
          },
          {
            id: 'd2',
            index: 2,
            label: '第 2 天',
            date: '12/30 (日)',
            hours: '10:30 – 16:00',
            halls: ['南１２', '西１２'],
            routeProgress: '2 / 5 攤',
            frozen: false,
            onlineRunners: ['桐生', '美咲', '千夏'],
            tasks: [
              {
                id: 't-d2-a02b',
                hall: '南１２',
                boothCode: 'あ-02b',
                circle: '白磁堂',
                priority: 'high',
                status: 'pending',
                deferredLabel: null,
                assignees: ['桐生', '千夏'],
                buyer: null,
                recorder: null,
                needsAllocation: false,
                items: [
                  { id: 'd2i1', name: '陶芸写真集《白磁の肌》', unit: '本', origPrice: 2200, fieldPrice: 2200, origQty: 2, fieldQty: 2, note: '' },
                  { id: 'd2i2', name: '和紙しおり 3枚セット', unit: '組', origPrice: 600, fieldPrice: 600, origQty: 2, fieldQty: 2, note: '' },
                ],
                customerNotes: [
                  { customer: '青禾（2項）', text: '開場第一順位，請先確認是否附初回明信片。' },
                ],
                thumb: { id: 'd2a', kind: 'cover', palette: 'pine', code: 'あ-02b', title: '白磁の肌', sub: '写真集', badge: '新刊' },
                gallery: [
                  { id: 'd2g1', kind: 'cover', palette: 'pine', code: '南12 あ-02b', title: '白磁の肌', sub: '初回限定帯付', badge: '新刊', caption: '品書封面圖' },
                ],
                comments: [],
              },
              {
                id: 't-d2-i14a',
                hall: '南１２',
                boothCode: 'い-14a',
                circle: '琥珀舎',
                priority: 'normal',
                status: 'partial',
                deferredLabel: null,
                assignees: ['美咲'],
                buyer: '美咲',
                recorder: '桐生',
                needsAllocation: true,
                allocationResolved: false,
                allocation: [
                  { customer: '雫音', requested: 2, allocated: 1 },
                  { customer: '藍灣', requested: 1, allocated: 1 },
                ],
                items: [
                  { id: 'd2i3', name: '鉱物図鑑ミニ冊子 Vol.4', unit: '本', origPrice: 900, fieldPrice: 1000, origQty: 3, fieldQty: 2, note: '現場價 ¥1,000，餘量僅剩 2 本' },
                ],
                customerNotes: [
                  { customer: '雫音（2項）', text: '少貨時優先保底 1 本，剩餘交給其他團員分配。' },
                  { customer: '藍灣（1項）', text: '需要 1 本即可。' },
                ],
                thumb: { id: 'd2b', kind: 'menu', palette: 'amber', code: 'い-14a', title: '琥珀舎', priceText: '¥1,000', badge: '品書' },
                gallery: [
                  { id: 'd2g2', kind: 'menu', palette: 'amber', code: '南12 い-14a', title: '琥珀舎', priceText: '¥1,000', caption: '品書圖 · 鉱物図鑑 Vol.4' },
                ],
                comments: [],
              },
              {
                id: 't-d2-me08a',
                hall: '西１２',
                boothCode: 'め-08a',
                circle: '翠雨レコード',
                priority: 'normal',
                status: 'done',
                deferredLabel: null,
                assignees: ['千夏'],
                buyer: '千夏',
                recorder: '千夏',
                needsAllocation: false,
                items: [
                  { id: 'd2i4', name: 'アンビエントEP《翠雨》', unit: '張', origPrice: 1500, fieldPrice: 1500, origQty: 2, fieldQty: 2, note: '' },
                ],
                customerNotes: [
                  { customer: '灯里（1項）', text: '附歌詞折頁，現場已核對完好。' },
                ],
                thumb: { id: 'd2c', kind: 'cover', palette: 'sea', code: 'め-08a', title: '翠雨 EP', sub: 'Ambient', badge: 'CD' },
                gallery: [
                  { id: 'd2g3', kind: 'cover', palette: 'sea', code: '西12 め-08a', title: '翠雨 EP', sub: 'Paper Sleeve', badge: 'CD', caption: 'CD 封套圖' },
                ],
                comments: [],
              },
              {
                id: 't-d2-mu21b',
                hall: '西１２',
                boothCode: 'む-21b',
                circle: '珈琲と本',
                priority: 'low',
                status: 'pending',
                deferredLabel: '13:00 返攤',
                assignees: ['美咲'],
                buyer: null,
                recorder: null,
                needsAllocation: false,
                items: [
                  { id: 'd2i5', name: '東京純喫茶ガイド 2026冬', unit: '本', origPrice: 1100, fieldPrice: 1100, origQty: 1, fieldQty: 1, note: '' },
                ],
                customerNotes: [
                  { customer: '白桃（1項）', text: '下午攤主補貨後再去領取即可。' },
                ],
                thumb: { id: 'd2d', kind: 'cover', palette: 'amber', code: 'む-21b', title: '純喫茶案内', sub: '2026冬', badge: '評論' },
                gallery: [
                  { id: 'd2g4', kind: 'booth', palette: 'amber', code: '西12 む-21b', title: '珈琲と本', sub: '西2 評論島中段', caption: '攤位位置示意' },
                ],
                comments: [],
              },
              {
                id: 't-d2-ka05a',
                hall: '南１２',
                boothCode: 'か-05a',
                circle: '雨音設計室',
                priority: 'normal',
                status: 'done',
                deferredLabel: null,
                assignees: ['桐生'],
                buyer: '桐生',
                recorder: '桐生',
                needsAllocation: false,
                items: [
                  { id: 'd2i6', name: 'UI タイポグラフィ小冊子', unit: '本', origPrice: 1600, fieldPrice: 1600, origQty: 1, fieldQty: 1, note: '' },
                ],
                customerNotes: [
                  { customer: '青禾（1項）', text: '日文排版技術本，買全完成。' },
                ],
                thumb: { id: 'd2e', kind: 'cover', palette: 'indigo', code: 'か-05a', title: '雨音設計', sub: 'Typography', badge: '技術' },
                gallery: [
                  { id: 'd2g5', kind: 'cover', palette: 'indigo', code: '南12 か-05a', title: '雨音設計', sub: 'B5 / 48P', badge: '技術', caption: '封面圖' },
                ],
                comments: [],
              },
            ],
          },
        ],
      },
      m3aki: {
        id: 'm3aki',
        teamId: 'team-hoshimi',
        name: 'M3-2026秋 音系即売会',
        venue: '東京流通センター (TRC)',
        statusLabel: '準備中',
        days: [
          {
            id: 'd1',
            index: 1,
            label: '第 1 天',
            date: '10/25 (日)',
            hours: '10:30 – 15:30',
            halls: ['第一展示場', '第二展示場 1F'],
            routeProgress: '1 / 2 攤',
            frozen: false,
            onlineRunners: ['桐生', '美咲'],
            tasks: [
              {
                id: 't-m3-a12',
                hall: '第一展示場',
                boothCode: 'A-12a',
                circle: '月白サウンド',
                priority: 'high',
                status: 'pending',
                deferredLabel: null,
                assignees: ['美咲'],
                buyer: null,
                recorder: null,
                needsAllocation: false,
                items: [
                  { id: 'm3i1', name: '1st Album《月白の残響》', unit: '張', origPrice: 2200, fieldPrice: 2200, origQty: 2, fieldQty: 2, note: '場領特典下載卡' },
                ],
                customerNotes: [{ customer: '灯里（1項）', text: '確認是否附 M3 會場限定下載卡。' }],
                thumb: { id: 'm3a', kind: 'cover', palette: 'pine', code: 'A-12a', title: '月白の残響', sub: 'M3-2026秋', badge: '新譜' },
                gallery: [
                  { id: 'm3g1', kind: 'cover', palette: 'pine', code: '第一展示場 A-12a', title: '月白の残響', sub: 'Full Album', badge: '新譜', caption: '封面圖' },
                ],
                comments: [],
              },
              {
                id: 't-m3-k04',
                hall: '第二展示場 1F',
                boothCode: 'か-04b',
                circle: '硝子音工房',
                priority: 'normal',
                status: 'done',
                deferredLabel: null,
                assignees: ['桐生'],
                buyer: '桐生',
                recorder: '桐生',
                needsAllocation: false,
                items: [
                  { id: 'm3i2', name: 'インストミニアルバム《硝子窓》', unit: '張', origPrice: 1500, fieldPrice: 1500, origQty: 1, fieldQty: 1, note: '' },
                ],
                customerNotes: [{ customer: '青禾（1項）', text: '已完成現場購入。' }],
                thumb: { id: 'm3b', kind: 'cover', palette: 'sky', code: 'か-04b', title: '硝子窓', sub: 'Instrumental', badge: 'CD' },
                gallery: [
                  { id: 'm3g2', kind: 'cover', palette: 'sea', code: '第二展示場 か-04b', title: '硝子窓', sub: '6 Tracks', badge: 'CD', caption: 'CD 封套圖' },
                ],
                comments: [],
              },
            ],
          },
        ],
      },
    },
  };

  /* ------------------------------------------------------------------------
     Application State + Local Preference Persistence
     ------------------------------------------------------------------------ */
  const systemDarkMq = window.matchMedia('(prefers-color-scheme: dark)');

  function loadInitialPrefs() {
    const fallbackView = window.innerWidth <= 1060 ? 'workspace' : 'split';
    const defaults = { theme: 'pine', variant: 'a', mode: 'light', view: fallbackView, sidebarCollapsed: false };
    let saved = {};
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) saved = JSON.parse(raw);
    } catch {
      /* ignore storage access issues */
    }
    const params = new URLSearchParams(window.location.search);
    const pick = (key, valid, def) => {
      const q = params.get(key);
      if (q && valid.includes(q)) return q;
      if (saved[key] && valid.includes(saved[key])) return saved[key];
      return def;
    };
    return {
      theme: pick('theme', ['pine', 'sky', 'terracotta', 'indigo'], defaults.theme),
      variant: pick('variant', ['a', 'b', 'c'], defaults.variant),
      mode: pick('mode', ['light', 'dark', 'system'], defaults.mode),
      view: pick('view', ['split', 'workspace', 'mobile'], defaults.view),
      sidebarCollapsed: Boolean(saved.sidebarCollapsed),
    };
  }

  const prefs = loadInitialPrefs();
  const state = {
    ...prefs,
    specOpen: false,
    mobileLabOpen: false,
    mobileNavOpen: false,
    contextMenuOpen: false,
    scope: 'event', // personal | team | event
    teamId: 'team-hoshimi',
    eventId: 'c109',
    dayId: 'd1',
    navTab: 'tasks', // tasks | reconciliation | maps | import | members | schedule
    wsHall: 'all',
    wsStatus: 'all',
    wsSearch: '',
    selectedTaskId: 't-a07a-e123',
    reconQueue: 'all',
    // Mobile field state
    phoneWidth: 'standard', // standard | compact
    mfTab: 'todo', // todo | map | recon | chat | settings
    mfHall: 'all',
    mfFilter: 'all',
    mfSearch: '',
    mfSwipedTaskId: null,
    drawerOpen: false,
    drawerSnap: 'mid', // low | mid | high
    drawerTaskId: 't-a07a-e123',
    drawerNoteIndex: 0,
    drawerSlideIndex: 0,
  };

  function savePrefs() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          theme: state.theme,
          variant: state.variant,
          mode: state.mode,
          view: state.view,
          sidebarCollapsed: state.sidebarCollapsed,
        })
      );
    } catch {
      /* ignore */
    }
  }

  /* ------------------------------------------------------------------------
     Domain Calculations (Accurate Original vs Field Totals & Deltas)
     ------------------------------------------------------------------------ */
  const currentEvent = () => DATA.events[state.eventId] || DATA.events.c109;
  const currentTeam = () => DATA.teams.find((t) => t.id === state.teamId) || DATA.teams[0];
  const currentDay = () => {
    const ev = currentEvent();
    return ev.days.find((d) => d.id === state.dayId) || ev.days[0];
  };

  function taskMetrics(task) {
    let planned = 0;
    let actual = 0;
    let hasUnknownPrice = false;
    let hasPriceDiff = false;
    let hasQtyDiff = false;
    let totalOrigQty = 0;
    let totalFieldQty = 0;

    for (const item of task.items) {
      totalOrigQty += item.origQty;
      totalFieldQty += item.fieldQty;
      if (item.origPrice == null) {
        hasUnknownPrice = true;
      } else {
        planned += item.origPrice * item.origQty;
      }
      if (item.fieldPrice != null) {
        if (task.status !== 'pending') {
          actual += item.fieldPrice * item.fieldQty;
        }
      }
      if (item.origPrice != null && item.fieldPrice != null && item.origPrice !== item.fieldPrice) {
        hasPriceDiff = true;
      }
      if (item.origQty !== item.fieldQty && task.status !== 'pending') {
        hasQtyDiff = true;
      }
    }
    if (task.boothExpense) {
      actual += task.boothExpense;
    }
    const displayTotal = task.status === 'pending' ? (hasUnknownPrice && planned === 0 ? null : planned) : actual;
    const delta = task.status === 'pending' || hasUnknownPrice ? null : actual - planned;
    return { planned, actual, displayTotal, delta, hasUnknownPrice, hasPriceDiff, hasQtyDiff, totalOrigQty, totalFieldQty };
  }

  function daySummary(day) {
    let plannedTotal = 0;
    let actualTotal = 0;
    let doneCount = 0;
    let partialCount = 0;
    let deferredCount = 0;
    let diffOrPendingCount = 0;
    let unknownCount = 0;
    let knownPlannedForRecorded = 0;
    let knownActualForRecorded = 0;

    for (const task of day.tasks) {
      const m = taskMetrics(task);
      plannedTotal += m.planned;
      if (m.hasUnknownPrice) unknownCount += 1;
      if (task.status === 'done' || task.status === 'unavailable') doneCount += 1;
      if (task.status === 'partial') partialCount += 1;
      if (task.deferredLabel) deferredCount += 1;
      if (task.status !== 'pending') {
        actualTotal += m.actual;
        if (!m.hasUnknownPrice) {
          knownPlannedForRecorded += m.planned;
          knownActualForRecorded += m.actual;
        }
      }
      if (m.hasPriceDiff || (task.needsAllocation && !task.allocationResolved) || task.status === 'unavailable' || m.hasUnknownPrice) {
        diffOrPendingCount += 1;
      }
    }
    return {
      total: day.tasks.length,
      doneCount,
      partialCount,
      deferredCount,
      plannedTotal,
      actualTotal,
      knownDelta: knownActualForRecorded - knownPlannedForRecorded,
      diffOrPendingCount,
      unknownCount,
    };
  }

  function statusMeta(task) {
    if (task.status === 'done') return { cls: 'ok', label: '買全完成' };
    if (task.status === 'partial') {
      return {
        cls: 'warn',
        label: task.needsAllocation && !task.allocationResolved ? '少貨 · 待分配' : '少貨已記',
      };
    }
    if (task.status === 'unavailable') return { cls: 'danger', label: '完售無貨' };
    if (task.deferredLabel) return { cls: 'warn', label: task.deferredLabel };
    return { cls: 'neutral', label: '未購買' };
  }

  /* ------------------------------------------------------------------------
     Theme / Variant / Mode / Toast Controller
     ------------------------------------------------------------------------ */
  let toastTimer;
  function showToast(message) {
    const el = document.getElementById('lab-toast');
    if (!el) return;
    el.textContent = message;
    el.dataset.visible = 'true';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.dataset.visible = 'false';
    }, 2400);
  }

  function applyDesignSystem() {
    const root = document.documentElement;
    const resolved = state.mode === 'system' ? (systemDarkMq.matches ? 'dark' : 'light') : state.mode;
    root.dataset.theme = state.theme;
    root.dataset.variant = state.variant;
    root.dataset.mode = state.mode;
    root.dataset.resolvedMode = resolved;

    const stage = document.getElementById('lab-stage');
    if (stage) stage.dataset.view = state.view;

    const phone = document.getElementById('phone-device');
    if (phone) phone.dataset.width = state.phoneWidth;

    const widthBtn = document.getElementById('toggle-phone-width');
    if (widthBtn) widthBtn.textContent = state.phoneWidth === 'compact' ? '360px 精簡' : '390px 標準';

    // Update pressed states in lab bar
    document.querySelectorAll('[data-set-view]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.setView === state.view));
    });
    document.querySelectorAll('[data-set-variant]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.setVariant === state.variant));
    });
    document.querySelectorAll('[data-set-theme]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.setTheme === state.theme));
    });
    document.querySelectorAll('[data-set-mode]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.setMode === state.mode));
    });

    // Update mobile lab summary pill
    const summaryEl = document.getElementById('lab-mobile-summary');
    const swatchEl = document.getElementById('lab-mobile-swatch');
    if (summaryEl) {
      summaryEl.textContent = `風格 ${VARIANT_META[state.variant].code} · ${THEME_META[state.theme].label} · ${MODE_META[state.mode]}`;
    }
    if (swatchEl) {
      swatchEl.className = `lab-swatch lab-swatch--${state.theme}`;
    }

    // Update theme-color meta tag for mobile browsers
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      const canvasColor = getComputedStyle(root).getPropertyValue('--canvas').trim();
      if (canvasColor) metaTheme.setAttribute('content', canvasColor);
    }

    renderSpecDrawer();
  }

  function renderSpecDrawer() {
    const drawer = document.getElementById('lab-spec-drawer');
    if (!drawer) return;
    drawer.hidden = !state.specOpen;
    const toggle = document.getElementById('lab-spec-toggle');
    if (toggle) toggle.setAttribute('aria-expanded', String(state.specOpen));
    if (!state.specOpen) return;

    const v = VARIANT_META[state.variant];
    const t = THEME_META[state.theme];
    const resolved = document.documentElement.dataset.resolvedMode;

    const tokenCards = [
      { label: 'Canvas', token: '--canvas', bg: 'var(--canvas)' },
      { label: 'Surface Low', token: '--surface-low', bg: 'var(--surface-low)' },
      { label: 'Card Surface', token: '--card-bg', bg: 'var(--card-bg)' },
      { label: 'Accent 主色', token: '--accent', bg: 'var(--accent)' },
      { label: 'Accent Soft', token: '--accent-soft', bg: 'var(--accent-soft)' },
      { label: 'Success 買全', token: '--ok-bg', bg: 'var(--ok-bg)' },
      { label: 'Warn 少貨／滯後', token: '--warn-bg', bg: 'var(--warn-bg)' },
      { label: 'Danger 無貨', token: '--danger-bg', bg: 'var(--danger-bg)' },
    ];

    drawer.innerHTML = `
      <div class="lab-spec-summary">
        <strong>風格 ${esc(v.code)}｜${esc(v.name)} <span class="lab-bar__tag">${esc(v.ratio)}</span></strong>
        <p>${esc(v.desc)}</p>
        <div class="lab-spec-chips">
          ${v.specs.map((s) => `<span class="lab-spec-chip">${esc(s)}</span>`).join('')}
          <span class="lab-spec-chip mono">主題：${esc(t.label)} H=${esc(t.hue)} · ${resolved === 'dark' ? 'Dark' : 'Light'}</span>
        </div>
      </div>
      <div class="lab-token-swatches">
        ${tokenCards
          .map(
            (c) => `
          <div class="lab-token-card">
            <span class="lab-token-dot" style="background:${c.bg}"></span>
            <div class="lab-token-meta">
              <span>${esc(c.label)}</span>
              <code>${esc(c.token)}</code>
            </div>
          </div>`
          )
          .join('')}
      </div>
    `;
  }

  /* ------------------------------------------------------------------------
     Render Prototype 1: Desktop / Responsive Workspace Shell
     ------------------------------------------------------------------------ */
  function renderWorkspace() {
    const mount = document.getElementById('workspace-root');
    if (!mount) return;

    const ev = currentEvent();
    const team = currentTeam();
    const day = currentDay();
    const sum = daySummary(day);

    // Ensure valid selected task within current day
    if (!day.tasks.some((t) => t.id === state.selectedTaskId)) {
      state.selectedTaskId = day.tasks[0]?.id || null;
    }

    const mobileDayPill = document.getElementById('mobile-day-pill');
    if (mobileDayPill) {
      mobileDayPill.textContent = `${ev.name.split(' ')[0]} · ${day.label} 聯動`;
    }

    // Preserve workspace search focus if active
    const activeEl = document.activeElement;
    const hadWsSearchFocus = activeEl && activeEl.id === 'ws-search-input';
    const wsSelStart = hadWsSearchFocus ? activeEl.selectionStart : null;

    const eventNavItems = [
      { id: 'tasks', label: '任務管理', icon: 'listTodo', badge: String(day.tasks.length) },
      {
        id: 'reconciliation',
        label: '對照結算',
        icon: 'receipt',
        badge: sum.diffOrPendingCount > 0 ? `${sum.diffOrPendingCount} 待核` : '已齊',
        warn: sum.diffOrPendingCount > 0,
      },
      { id: 'maps', label: '活動地圖', icon: 'map', badge: 'v158' },
      { id: 'import', label: '需求導入', icon: 'fileInput', badge: 'v2' },
      { id: 'members', label: '成員權限', icon: 'users', badge: `${day.onlineRunners.length}人` },
      { id: 'schedule', label: '日程設定', icon: 'calendar', badge: `${ev.days.length}日` },
    ];

    const teamNavItems = [
      { id: 'team-events', label: '團隊活動目錄', icon: 'calendar', badge: '2' },
      { id: 'team-maps', label: '可複用地圖模板庫', icon: 'map', badge: String(team.templates) },
      { id: 'team-members', label: '正式成員與合言葉', icon: 'users', badge: String(team.members) },
    ];

    const personalNavItems = [
      { id: 'personal-home', label: '我的行程總覽', icon: 'user', badge: '2場' },
      { id: 'personal-prefs', label: '外觀與本機偏好', icon: 'sliders', badge: THEME_META[state.theme].label },
    ];

    const scopeContextTitle =
      state.scope === 'event' ? ev.name : state.scope === 'team' ? team.name : '桐生（個人帳號）';
    const scopeContextEyebrow =
      state.scope === 'event'
        ? `${team.name} · ${ev.statusLabel}`
        : state.scope === 'team'
          ? `團隊工作區 · ${team.role}`
          : '個人工作台 · 跨團隊視角';

    const navList = state.scope === 'event' ? eventNavItems : state.scope === 'team' ? teamNavItems : personalNavItems;
    if (!navList.some((n) => n.id === state.navTab)) {
      state.navTab = navList[0].id;
    }

    const activeNavObj = navList.find((n) => n.id === state.navTab) || navList[0];

    // Context Dropdown Options
    const contextOptionsHtml =
      state.scope === 'event'
        ? Object.values(DATA.events)
            .map(
              (item) => `
          <button type="button" class="ws-context-option" data-pick-event="${item.id}" aria-selected="${item.id === ev.id}">
            <span>${esc(item.name)}</span>
            <span class="status-badge status-badge--${item.statusLabel === '進行中' ? 'ok' : 'info'}">${esc(item.statusLabel)}</span>
          </button>`
            )
            .join('')
        : DATA.teams
            .map(
              (item) => `
          <button type="button" class="ws-context-option" data-pick-team="${item.id}" aria-selected="${item.id === team.id}">
            <span>${esc(item.name)}</span>
            <span class="status-badge status-badge--neutral">${esc(item.role)}</span>
          </button>`
            )
            .join('');

    mount.innerHTML = `
      <div class="ws-frame" id="ws-frame" data-sidebar-collapsed="${state.sidebarCollapsed}" data-mobile-nav="${state.mobileNavOpen ? 'open' : 'closed'}">
        <div class="ws-sidebar-backdrop" data-close-mobile-nav="true"></div>

        <!-- Left Context Sidebar -->
        <aside class="ws-sidebar" aria-label="工作區上下文側邊欄">
          <div class="ws-brand-row">
            <div class="ws-brand-mark">
              <img src="./icon.svg" alt="" />
              <div class="ws-brand-name">
                <strong>ソクバイ</strong>
                <small>即売会オーダーメイド</small>
              </div>
            </div>
            <button type="button" class="ws-icon-btn" data-toggle-sidebar="true" title="收合或展開側邊欄" aria-label="切換側邊欄收合">
              ${icon('panelLeft', 16)}
            </button>
          </div>

          <!-- Top Scope Switcher: 個人 / 團隊 / 活動 -->
          <div class="ws-scope-seg" role="group" aria-label="切換個人、團隊或活動上下文">
            <button type="button" class="ws-scope-btn" data-set-scope="personal" aria-pressed="${state.scope === 'personal'}">個人</button>
            <button type="button" class="ws-scope-btn" data-set-scope="team" aria-pressed="${state.scope === 'team'}">團隊</button>
            <button type="button" class="ws-scope-btn" data-set-scope="event" aria-pressed="${state.scope === 'event'}">活動</button>
          </div>

          <!-- Active Context Picker -->
          <div class="ws-context-card">
            <button type="button" class="ws-context-trigger" data-toggle-context-menu="true" aria-expanded="${state.contextMenuOpen}">
              <div class="ws-context-info">
                <span class="ws-context-eyebrow">${esc(scopeContextEyebrow)}</span>
                <span class="ws-context-name">${esc(scopeContextTitle)}</span>
              </div>
              ${icon('chevronDown', 15)}
            </button>
            <div class="ws-context-menu" ${state.contextMenuOpen ? '' : 'hidden'}>
              ${contextOptionsHtml}
            </div>
          </div>

          <!-- Prominent Enter Field Primary CTA (Event Context) -->
          ${
            state.scope === 'event'
              ? `
            <button type="button" class="ws-enter-field" data-enter-field="true" title="進入手機現場模式">
              <span class="ws-enter-field__lead">
                <span class="ws-enter-field__icon">${icon('zap', 16)}</span>
                <span class="ws-enter-field__text">
                  <strong>進入現場</strong>
                  <small class="num">${esc(day.label)} · ${esc(day.halls[0])}（${day.onlineRunners.length}人在線）</small>
                </span>
              </span>
              <span class="live-dot" aria-hidden="true"></span>
            </button>`
              : ''
          }

          <div class="ws-nav-section-label">${state.scope === 'event' ? '活動導航' : state.scope === 'team' ? '團隊管理' : '個人區'}</div>
          <nav class="ws-nav" aria-label="一級功能導航">
            ${navList
              .map(
                (item) => `
              <button
                type="button"
                class="ws-nav-item"
                data-set-nav="${item.id}"
                aria-current="${state.navTab === item.id ? 'page' : 'false'}"
                title="${esc(item.label)}"
              >
                ${icon(item.icon, 16)}
                <span class="ws-nav-item__label">${esc(item.label)}</span>
                ${
                  item.badge
                    ? `<span class="ws-nav-item__badge num ${item.warn ? 'ws-nav-item__badge--warn' : ''}">${esc(item.badge)}</span>`
                    : ''
                }
              </button>`
              )
              .join('')}
          </nav>

          <div class="ws-sidebar-foot">
            <div class="ws-user-chip">
              <span class="ws-avatar">桐</span>
              <div class="ws-user-meta">
                <strong>桐生・隊長</strong>
                <small>團隊管理者 · 線上</small>
              </div>
            </div>
            <span class="status-badge status-badge--neutral mono" style="font-size:0.64rem;">v0.1</span>
          </div>
        </aside>

        <!-- Main Workspace Column -->
        <div class="ws-main">
          <header class="ws-topbar">
            <div class="ws-topbar__left">
              <button type="button" class="ws-icon-btn ws-menu-btn" data-open-mobile-nav="true" aria-label="開啟側邊導航選單">
                ${icon('menu', 18)}
              </button>
              <div class="ws-breadcrumb">
                <span>${esc(team.name)}</span>
                ${icon('chevronRight', 13)}
                ${state.scope === 'event' ? `<span>${esc(ev.name)}</span>${icon('chevronRight', 13)}` : ''}
                <strong>${esc(activeNavObj.label)}</strong>
              </div>
            </div>

            <!-- Global Multi-Day Linked Switcher (Event Scope) -->
            ${
              state.scope === 'event'
                ? `
              <div class="day-switcher" role="group" aria-label="全域活動日程切換">
                ${ev.days
                  .map(
                    (d) => `
                  <button
                    type="button"
                    class="day-switcher__btn num"
                    data-set-day="${d.id}"
                    aria-pressed="${d.id === day.id}"
                  >
                    <span>${esc(d.label)}</span>
                    <span class="day-switcher__date">${esc(d.date)}</span>
                  </button>`
                  )
                  .join('')}
              </div>`
                : ''
            }

            <div class="ws-topbar__right">
              ${
                state.scope === 'event' && (state.navTab === 'tasks' || state.navTab === 'reconciliation')
                  ? `
                <label class="ws-search">
                  ${icon('search', 14)}
                  <input
                    id="ws-search-input"
                    type="search"
                    placeholder="搜尋攤位、社團、商品…"
                    value="${esc(state.wsSearch)}"
                    aria-label="搜尋任務或帳目"
                  />
                </label>`
                  : ''
              }
              <span class="ws-sync-pill" title="與手機現場即時雙向同步">
                <i></i><span>即時同步</span>
              </span>
            </div>
          </header>

          <div class="ws-body">
            ${renderWorkspaceContent(ev, team, day, sum)}
          </div>
        </div>
      </div>
    `;

    if (hadWsSearchFocus) {
      const nextInput = document.getElementById('ws-search-input');
      if (nextInput) {
        nextInput.focus();
        if (wsSelStart != null) nextInput.setSelectionRange(wsSelStart, wsSelStart);
      }
    }
  }

  function renderWorkspaceContent(ev, team, day, sum) {
    if (state.scope === 'personal') return renderPersonalView();
    if (state.scope === 'team') return renderTeamView(team);

    switch (state.navTab) {
      case 'reconciliation':
        return renderReconciliationView(ev, day, sum);
      case 'maps':
        return renderMapsView(ev, day);
      case 'import':
        return renderImportView(ev, day);
      case 'members':
        return renderMembersView(ev, day);
      case 'schedule':
        return renderScheduleView(ev, day);
      case 'tasks':
      default:
        return renderTasksView(ev, day, sum);
    }
  }

  function filterTasks(tasks, hall, statusFilter, query) {
    const q = query.trim().toLowerCase();
    return tasks.filter((t) => {
      if (hall !== 'all' && t.hall !== hall) return false;
      if (statusFilter === 'pending' && t.status !== 'pending') return false;
      if (statusFilter === 'partial' && t.status !== 'partial') return false;
      if (statusFilter === 'done' && t.status !== 'done' && t.status !== 'unavailable') return false;
      if (statusFilter === 'deferred' && !t.deferredLabel) return false;
      if (statusFilter === 'mine' && !t.assignees.includes('桐生') && !t.assignees.includes('健太')) return false;
      if (!q) return true;
      const haystack = [
        t.boothCode,
        t.circle,
        t.hall,
        ...t.assignees,
        ...t.items.map((i) => i.name),
        ...t.customerNotes.map((n) => n.customer + n.text),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }

  function renderTasksView(ev, day, sum) {
    const filtered = filterTasks(day.tasks, state.wsHall, state.wsStatus, state.wsSearch);
    const selectedTask = filtered.find((t) => t.id === state.selectedTaskId) || filtered[0] || day.tasks[0];
    const pct = sum.total ? Math.round(((sum.doneCount + sum.partialCount * 0.5) / sum.total) * 100) : 0;
    const allocTask = day.tasks.find((t) => t.needsAllocation && !t.allocationResolved);

    return `
      <div class="ws-header-row">
        <div>
          <h1>任務管理 · ${esc(day.label)} <span class="mono" style="font-size:0.86rem;font-weight:600;color:var(--ink-muted);">${esc(day.date)}</span></h1>
          <p>${esc(ev.venue)}（${esc(day.hours)}）· 當天成員可直接處理共享任務，購買記錄獨立保存實際購買人。</p>
        </div>
        <div class="ws-action-group">
          <button type="button" class="btn-ghost" data-set-nav="reconciliation">
            ${icon('receipt', 15)} 前往對照結算
          </button>
          <button type="button" class="btn-primary" data-toast-msg="已開啟「新增攤位任務」表單（原型示意）">
            ${icon('plus', 15)} 新增任務
          </button>
        </div>
      </div>

      <!-- KPI Summary Strip -->
      <div class="kpi-grid">
        <div class="kpi-card">
          <span class="kpi-card__label"><span>攤位完成進度</span><span class="mono">${pct}%</span></span>
          <strong class="kpi-card__value num">${sum.doneCount} / ${sum.total} <span style="font-size:0.78rem;font-weight:600;color:var(--ink-muted);">攤</span></strong>
          <div class="kpi-progress"><span style="width:${pct}%"></span></div>
        </div>
        <div class="kpi-card">
          <span class="kpi-card__label"><span>本日計畫預算</span><span>JPY</span></span>
          <strong class="kpi-card__value mono">${formatYen(sum.plannedTotal)}</strong>
          <span class="kpi-card__sub num">${sum.unknownCount > 0 ? `含 ${sum.unknownCount} 攤單價現場確認` : '全部參考價已填寫'}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-card__label"><span>已記錄實付</span><span class="status-badge status-badge--${sum.knownDelta > 0 ? 'warn' : 'ok'} mono">${formatSignedYen(sum.knownDelta)}</span></span>
          <strong class="kpi-card__value mono">${formatYen(sum.actualTotal)}</strong>
          <span class="kpi-card__sub">即時彙整現場收據</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-card__label"><span>異常與待核對</span><span>${icon('alert', 14)}</span></span>
          <strong class="kpi-card__value num">${sum.diffOrPendingCount} <span style="font-size:0.78rem;font-weight:600;color:var(--ink-muted);">項</span></strong>
          <span class="kpi-card__sub">少貨 ${sum.partialCount} · 返攤滯後 ${sum.deferredCount}</span>
        </div>
      </div>

      <!-- Filter Chips -->
      <div class="filter-row">
        <div class="chip-strip" role="group" aria-label="展廳篩選">
          <button type="button" class="filter-chip" data-ws-hall="all" aria-pressed="${state.wsHall === 'all'}">
            全部展廳 <span class="filter-chip__count num">${day.tasks.length}</span>
          </button>
          ${day.halls
            .map((h) => {
              const cnt = day.tasks.filter((t) => t.hall === h).length;
              return `<button type="button" class="filter-chip" data-ws-hall="${esc(h)}" aria-pressed="${state.wsHall === h}">
                ${esc(h)} <span class="filter-chip__count num">${cnt}</span>
              </button>`;
            })
            .join('')}
        </div>
        <div class="chip-strip" role="group" aria-label="狀態篩選">
          ${[
            ['all', '全部'],
            ['pending', '未購買'],
            ['partial', '少貨'],
            ['deferred', '返攤滯後'],
            ['done', '已完成'],
          ]
            .map(
              ([k, lbl]) => `
            <button type="button" class="filter-chip" data-ws-status="${k}" aria-pressed="${state.wsStatus === k}">${lbl}</button>`
            )
            .join('')}
        </div>
      </div>

      <!-- Main Master-Detail Grid -->
      <div class="ws-split-grid">
        <!-- Left: Booth Task List -->
        <section class="ws-surface" aria-label="當日攤位任務清單">
          <div class="ws-surface__head">
            <h2>${icon('listTodo', 16)} 攤位共享待辦（按日＋展廳分組）</h2>
            <span class="ws-surface__meta num">顯示 ${filtered.length} / ${day.tasks.length} 攤</span>
          </div>
          <div class="task-table-list">
            ${
              filtered.length === 0
                ? `<div style="padding:28px 16px;text-align:center;font-size:0.82rem;color:var(--ink-muted);">沒有符合篩選條件的攤位任務。</div>`
                : filtered
                    .map((task) => {
                      const m = taskMetrics(task);
                      const st = statusMeta(task);
                      const isDone = task.status === 'done' || task.status === 'unavailable';
                      const itemSummary = task.items
                        .map((i) => `${i.name} ×${task.status === 'pending' ? i.origQty : i.fieldQty}`)
                        .join(' · ');
                      return `
                <div
                  class="task-row"
                  data-select-ws-task="${task.id}"
                  data-selected="${selectedTask && selectedTask.id === task.id}"
                  data-done="${isDone}"
                  role="button"
                  tabindex="0"
                >
                  <button
                    type="button"
                    class="task-row__check"
                    data-toggle-task-done="${task.id}"
                    aria-pressed="${task.status === 'done'}"
                    data-partial="${task.status === 'partial'}"
                    aria-label="切換 ${esc(task.boothCode)} 完成狀態"
                  >
                    ${task.status === 'partial' ? icon('minus', 14) : icon('check', 14)}
                  </button>
                  <div class="task-row__main">
                    <div class="task-row__top">
                      <span class="booth-pill mono ${task.priority === 'high' ? 'booth-pill--high' : ''}">${esc(task.boothCode)}</span>
                      <span class="hall-tag">${esc(task.hall)}</span>
                      <span class="task-row__title">${esc(task.circle)}</span>
                      <span class="status-badge status-badge--${st.cls}">${esc(st.label)}</span>
                    </div>
                    <div class="task-row__items">${esc(itemSummary)}</div>
                    <div class="task-row__meta">
                      ${task.assignees.map((a) => `<span class="assignee-chip">${esc(a)}</span>`).join('')}
                      ${m.hasPriceDiff ? `<span class="status-badge status-badge--warn">現場改價</span>` : ''}
                      ${task.customerNotes.length > 1 ? `<span class="assignee-chip num">${task.customerNotes.length} 位客戶</span>` : ''}
                    </div>
                  </div>
                  <div class="task-row__right">
                    <span class="task-row__price mono">${formatYen(m.displayTotal)}</span>
                    <span class="task-row__price-sub mono">
                      ${task.status === 'pending' ? '參考預算' : m.delta != null ? `差額 ${formatSignedYen(m.delta)}` : '已記錄實付'}
                    </span>
                  </div>
                </div>`;
                    })
                    .join('')
            }
          </div>
        </section>

        <!-- Right: Selected Task Inspector + Live Reconciliation Card -->
        <div class="ws-side-stack">
          ${allocTask ? renderAllocationCard(allocTask) : ''}
          ${selectedTask ? renderTaskInspector(selectedTask) : ''}
        </div>
      </div>

      <!-- Compact Reconciliation Highlight Cards Row (Showcasing both Task & Recon on initial view) -->
      <section aria-label="對照結算摘要卡片示例">
        <div class="pane-caption" style="margin-top:4px;">
          <div class="pane-caption__left">
            <span>對照結算焦點卡片（與對照頁即時連動）</span>
          </div>
          <button type="button" class="btn-ghost" data-set-nav="reconciliation" style="height:28px;font-size:0.72rem;">
            開啟完整對照工作台 ${icon('arrowRight', 13)}
          </button>
        </div>
        <div class="recon-cards-grid">
          ${renderReconHighlightCards(day, sum)}
        </div>
      </section>
    `;
  }

  function renderAllocationCard(task) {
    const prod = task.items[0];
    const totalAllocated = task.allocation.reduce((acc, row) => acc + row.allocated, 0);
    const matchesBought = totalAllocated === prod.fieldQty;
    return `
      <section class="recon-alert-card" aria-label="同品少貨待分配卡片">
        <div class="recon-alert-card__top">
          <div>
            <h3>同品少貨待分配 · <span class="mono">${esc(task.boothCode)}</span> ${esc(task.circle)}</h3>
            <p>${esc(prod.name)} 原需 <strong class="num">${prod.origQty}</strong> ${prod.unit}、實購 <strong class="num">${prod.fieldQty}</strong> ${prod.unit}，正式結算前請確認各客戶件數。</p>
          </div>
          <span class="status-badge status-badge--warn mono">${totalAllocated}/${prod.fieldQty}</span>
        </div>
        <div class="alloc-rows">
          ${task.allocation
            .map(
              (row, idx) => `
            <div class="alloc-row">
              <span><strong>${esc(row.customer)}</strong> <small style="color:var(--ink-muted);">原需 ${row.requested} ${prod.unit}</small></span>
              <div class="alloc-stepper">
                <button type="button" data-alloc-step="${task.id}:${idx}:-1" aria-label="減少 ${esc(row.customer)} 件數" ${row.allocated <= 0 ? 'disabled' : ''}>−</button>
                <strong class="mono">${row.allocated}</strong>
                <button type="button" data-alloc-step="${task.id}:${idx}:1" aria-label="增加 ${esc(row.customer)} 件數" ${row.allocated >= row.requested ? 'disabled' : ''}>+</button>
              </div>
            </div>`
            )
            .join('')}
        </div>
        <button
          type="button"
          class="btn-primary"
          data-confirm-alloc="${task.id}"
          ${matchesBought ? '' : 'disabled'}
          style="width:100%;height:34px;font-size:0.77rem;"
        >
          ${matchesBought ? '確認客戶分配並寫入對照' : `請將合計調整為實購數 ${prod.fieldQty} 件`}
        </button>
      </section>
    `;
  }

  function renderTaskInspector(task) {
    const m = taskMetrics(task);
    const st = statusMeta(task);
    return `
      <aside class="ws-surface" aria-label="目前選取攤位明細">
        <div class="ws-surface__head">
          <h2><span class="mono">${esc(task.boothCode)}</span> ${esc(task.circle)}</h2>
          <span class="status-badge status-badge--${st.cls}">${esc(st.label)}</span>
        </div>
        <div class="inspector-body">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:0.74rem;color:var(--ink-muted);">
            <span>展廳：<strong style="color:var(--ink);">${esc(task.hall)}</strong></span>
            <span>指派：<strong style="color:var(--ink);">${esc(task.assignees.join('、'))}</strong></span>
            ${task.buyer ? `<span>購買人：<strong style="color:var(--ink);">${esc(task.buyer)}</strong></span>` : ''}
          </div>
          <div class="inspector-items">
            ${task.items
              .map(
                (item) => `
              <div class="inspector-item-line">
                <div style="min-width:0;">
                  <strong>${esc(item.name)}</strong>
                  ${item.note ? `<small>${esc(item.note)}</small>` : ''}
                </div>
                <div class="mono" style="text-align:right;white-space:nowrap;">
                  <strong>${formatYen(item.fieldPrice)} × ${task.status === 'pending' ? item.origQty : item.fieldQty}</strong>
                  ${
                    item.origPrice !== item.fieldPrice || (task.status !== 'pending' && item.origQty !== item.fieldQty)
                      ? `<small style="color:var(--warn-fg);">原 ${formatYen(item.origPrice)} × ${item.origQty}</small>`
                      : ''
                  }
                </div>
              </div>`
              )
              .join('')}
          </div>
          ${
            task.customerNotes[0]
              ? `<div class="inspector-note-box">
                  <strong style="display:block;font-size:0.72rem;color:var(--ink);margin-bottom:2px;">客戶備註 · ${esc(task.customerNotes[0].customer)}</strong>
                  ${esc(task.customerNotes[0].text)}
                </div>`
              : ''
          }
          <div style="display:flex;align-items:center;justify-content:space-between;padding-top:4px;border-top:1px solid var(--border-hairline);">
            <span style="font-size:0.75rem;color:var(--ink-muted);">攤位合計</span>
            <strong class="mono" style="font-size:1rem;">${formatYen(m.displayTotal)}</strong>
          </div>
          <button type="button" class="btn-tonal" data-open-in-mobile="${task.id}" style="width:100%;">
            ${icon('smartphone', 15)} 在手機現場端開啟此攤詳情抽屜
          </button>
        </div>
      </aside>
    `;
  }

  function renderReconHighlightCards(day, sum) {
    const diffTask = day.tasks.find((t) => taskMetrics(t).hasPriceDiff) || day.tasks[0];
    const dm = taskMetrics(diffTask);
    return `
      <article class="recon-card">
        <div class="recon-card__head">
          <div style="display:flex;align-items:center;gap:7px;">
            <span class="booth-pill mono">${esc(diffTask.boothCode)}</span>
            <strong style="font-size:0.86rem;">${esc(diffTask.circle)} · 現場價差對照</strong>
          </div>
          <span class="status-badge status-badge--${dm.hasPriceDiff ? 'warn' : 'ok'}">${dm.hasPriceDiff ? '價差待核' : '金額一致'}</span>
        </div>
        <div class="recon-card__metrics">
          <div><span>原需求估算</span><strong class="mono">${formatYen(dm.planned)}</strong></div>
          <div><span>已記實付</span><strong class="mono">${formatYen(dm.actual)}</strong></div>
          <div><span>已知差額</span><strong class="mono">${dm.delta == null ? '—' : formatSignedYen(dm.delta)}</strong></div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;font-size:0.73rem;color:var(--ink-muted);">
          <span>購買人：${esc(diffTask.buyer || '待購買')} · 錄入確認：${esc(diffTask.recorder || '待確認')}</span>
          <button type="button" class="btn-ghost" data-set-nav="reconciliation" style="height:27px;font-size:0.71rem;">核對明細</button>
        </div>
      </article>

      <article class="recon-card">
        <div class="recon-card__head">
          <strong style="font-size:0.86rem;">${esc(day.label)} 按日結算狀態</strong>
          <span class="status-badge status-badge--${day.frozen ? 'ok' : 'info'}">${day.frozen ? '已凍結 v1' : '對照草稿中'}</span>
        </div>
        <div class="recon-card__metrics">
          <div><span>完成／總攤數</span><strong class="mono">${sum.doneCount}/${sum.total}</strong></div>
          <div><span>累計實付</span><strong class="mono">${formatYen(sum.actualTotal)}</strong></div>
          <div><span>待分配／待定</span><strong class="mono">${sum.diffOrPendingCount} 項</strong></div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:0.73rem;color:var(--ink-muted);">
          <span>結算確認後將凍結當日帳目版本</span>
          <button type="button" class="btn-tonal" data-freeze-day="${day.id}" style="height:28px;font-size:0.72rem;">
            ${day.frozen ? '解除凍結示範' : '試凍結當日結算'}
          </button>
        </div>
      </article>
    `;
  }

  function renderReconciliationView(ev, day, sum) {
    const allocTask = day.tasks.find((t) => t.needsAllocation && !t.allocationResolved);
    const queues = [
      { id: 'all', label: '全部帳目', count: day.tasks.length },
      { id: 'diff', label: '價差與少貨', count: day.tasks.filter((t) => taskMetrics(t).hasPriceDiff || t.status === 'partial').length },
      { id: 'unrecorded', label: '未記錄／金額待定', count: day.tasks.filter((t) => t.status === 'pending' || taskMetrics(t).hasUnknownPrice).length },
      { id: 'done', label: '已核對完成', count: day.tasks.filter((t) => t.status === 'done' || t.status === 'unavailable').length },
    ];
    let rows = filterTasks(day.tasks, 'all', 'all', state.wsSearch);
    if (state.reconQueue === 'diff') rows = rows.filter((t) => taskMetrics(t).hasPriceDiff || t.status === 'partial');
    if (state.reconQueue === 'unrecorded') rows = rows.filter((t) => t.status === 'pending' || taskMetrics(t).hasUnknownPrice);
    if (state.reconQueue === 'done') rows = rows.filter((t) => t.status === 'done' || t.status === 'unavailable');

    return `
      <div class="ws-header-row">
        <div>
          <h1>對照與結算 · ${esc(day.label)} <span class="mono" style="font-size:0.86rem;color:var(--ink-muted);">${esc(day.date)}</span></h1>
          <p>原始需求、現場實購收據與結算凍結版本三層分離，數字嚴格採用等寬對齊。</p>
        </div>
        <div class="ws-action-group">
          <button type="button" class="btn-ghost" data-toast-msg="已匯出 ${esc(day.label)} 對照明細 JSON/CSV（原型示意）">匯出結算單</button>
          <button type="button" class="btn-primary" data-freeze-day="${day.id}">
            ${icon('shield', 15)} ${day.frozen ? '已凍結結算 v1（點擊解除）' : `確認並凍結 ${esc(day.label)} 結算`}
          </button>
        </div>
      </div>

      <div class="kpi-grid">
        <div class="kpi-card">
          <span class="kpi-card__label"><span>計畫金額</span><span>原需求</span></span>
          <strong class="kpi-card__value mono">${formatYen(sum.plannedTotal)}</strong>
          <span class="kpi-card__sub">${sum.unknownCount} 項價格待定</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-card__label"><span>已記錄實付</span><span>現場收據</span></span>
          <strong class="kpi-card__value mono">${formatYen(sum.actualTotal)}</strong>
          <span class="kpi-card__sub">含攤位雜費與更正</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-card__label"><span>已知實付差額</span><span>vs 計畫</span></span>
          <strong class="kpi-card__value mono ${sum.knownDelta > 0 ? 'kpi-card__value--pos' : 'kpi-card__value--neg'}">${formatSignedYen(sum.knownDelta)}</strong>
          <span class="kpi-card__sub">不含尚未記錄攤位</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-card__label"><span>待處理核對</span><span>結算前置</span></span>
          <strong class="kpi-card__value num">${sum.diffOrPendingCount} <span style="font-size:0.78rem;color:var(--ink-muted);">項</span></strong>
          <span class="kpi-card__sub">${day.frozen ? '當日已凍結' : '可提出補正確認'}</span>
        </div>
      </div>

      ${allocTask ? renderAllocationCard(allocTask) : ''}

      <div class="chip-strip" role="group" aria-label="對照佇列">
        ${queues
          .map(
            (q) => `
          <button type="button" class="filter-chip" data-recon-queue="${q.id}" aria-pressed="${state.reconQueue === q.id}">
            ${esc(q.label)} <span class="filter-chip__count num">${q.count}</span>
          </button>`
          )
          .join('')}
      </div>

      <div class="recon-cards-grid">
        ${rows
          .map((task) => {
            const m = taskMetrics(task);
            const st = statusMeta(task);
            return `
            <article class="recon-card">
              <div class="recon-card__head">
                <div style="display:flex;align-items:center;gap:7px;min-width:0;">
                  <span class="booth-pill mono">${esc(task.boothCode)}</span>
                  <span class="hall-tag">${esc(task.hall)}</span>
                  <strong style="font-size:0.86rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(task.circle)}</strong>
                </div>
                <span class="status-badge status-badge--${st.cls}">${esc(st.label)}</span>
              </div>
              <div class="recon-card__metrics">
                <div><span>計畫金額</span><strong class="mono">${m.hasUnknownPrice && m.planned === 0 ? '待定' : formatYen(m.planned)}</strong></div>
                <div><span>實付金額</span><strong class="mono">${task.status === 'pending' ? '—' : formatYen(m.actual)}</strong></div>
                <div><span>差額</span><strong class="mono">${m.delta == null ? '—' : formatSignedYen(m.delta)}</strong></div>
              </div>
              <div style="font-size:0.74rem;color:var(--ink-secondary);display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <span>購買人：<strong>${esc(task.buyer || '—')}</strong> · 對照確認：<strong>${esc(task.recorder || '—')}</strong></span>
                <button type="button" class="btn-ghost" data-open-in-mobile="${task.id}" style="height:26px;font-size:0.7rem;">查看現場收據</button>
              </div>
            </article>`;
          })
          .join('')}
      </div>
    `;
  }

  function renderMapsView(ev, day) {
    return `
      <div class="ws-header-row">
        <div>
          <h1>活動地圖 · ${esc(day.label)}</h1>
          <p>團隊地圖模板與活動現場快照獨立管理，修訂須經管理者確認套用才會進入現場。</p>
        </div>
        <button type="button" class="btn-tonal" data-toast-msg="地圖編輯器將保留既有操作，後續僅做風格統一換皮">開啟地圖編輯器（換皮範圍）</button>
      </div>
      <div class="module-cards-grid">
        ${day.halls
          .map(
            (hall, idx) => `
          <article class="module-panel">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <h3>${esc(ev.venue)} · ${esc(hall)}</h3>
              <span class="status-badge status-badge--${idx === 0 ? 'ok' : 'info'} mono">${idx === 0 ? 'rev.158 已套用' : 'rev.152 已套用'}</span>
            </div>
            <p>底層攤位格與 a/b 購買單元獨立匹配，同號跨展廳自動隔離不衝突。</p>
            <div class="mini-map-preview mono">
              ${day.tasks
                .filter((t) => t.hall === hall)
                .map((t) => {
                  const cls = t.status === 'done' ? 'done' : t.status === 'partial' || t.deferredLabel ? 'warn' : 'active';
                  return `<span class="mini-map-cell mini-map-cell--${cls}">${esc(t.boothCode)}</span>`;
                })
                .join('')}
              <span class="mini-map-cell">通道</span>
              <span class="mini-map-cell">出入口</span>
            </div>
          </article>`
          )
          .join('')}
      </div>
    `;
  }

  function renderImportView(ev, day) {
    return `
      <div class="ws-header-row">
        <div>
          <h1>需求導入 · v2 標準格式</h1>
          <p>使用從 1 起算的日序對應「${esc(ev.name)}」日程，保留原始客戶需求不覆寫。</p>
        </div>
        <button type="button" class="btn-primary" data-toast-msg="已模擬檢查 stallrun.demand-import.v2：11 個攤位全數匹配！">模擬驗證 v2 清單</button>
      </div>
      <div class="module-cards-grid">
        <article class="module-panel">
          <h3>最近一次匯入批次</h3>
          <div class="kv-list">
            <div class="kv-row"><span>檔案格式</span><strong class="mono">stallrun.demand-import.v2</strong></div>
            <div class="kv-row"><span>對應活動日</span><strong class="num">${esc(day.label)} · ${esc(day.date)}</strong></div>
            <div class="kv-row"><span>同號跨廳檢查</span><strong style="color:var(--ok-fg);">已區分 東123 A-07a / 東456 A-07a</strong></div>
            <div class="kv-row"><span>附圖載入</span><strong class="num">品書圖 8 張 · 攤位標牌 5 張</strong></div>
          </div>
        </article>
        <article class="module-panel">
          <h3>外部主系統相容邊界</h3>
          <p>原始需求（SourceRequest）、現場購買紀錄（PurchaseRecord）與結算版本（SettlementVersion）三層分離，支援重複增量匯入而不覆蓋現場實購紀錄。</p>
          <button type="button" class="btn-ghost" data-set-nav="tasks">返回任務管理清單</button>
        </article>
      </div>
    `;
  }

  function renderMembersView(ev, day) {
    return `
      <div class="ws-header-row">
        <div>
          <h1>成員權限與當日名冊 · ${esc(day.label)}</h1>
          <p>支援正式團隊成員、單場或單日授權參與；名冊／提醒與主聊天室可獨立授權。</p>
        </div>
        <button type="button" class="btn-tonal" data-toast-msg="已複製「${esc(day.label)}」專屬合言葉邀請連結">${icon('key', 14)} 複製合言葉加入連結</button>
      </div>
      <div class="module-cards-grid">
        <article class="module-panel">
          <h3>當日現場跑手名冊（${day.onlineRunners.length} 人）</h3>
          <div class="kv-list">
            ${day.onlineRunners
              .map(
                (name, idx) => `
              <div class="kv-row">
                <span><strong>${esc(name)}</strong> · ${idx === 0 ? '活動管理者' : idx < 3 ? '正式團隊成員' : '單日支援跑手'}</span>
                <span class="status-badge status-badge--${idx < 3 ? 'ok' : 'info'}">${idx < 3 ? '主聊天室 + 全日' : `僅限 ${esc(day.label)}`}</span>
              </div>`
              )
              .join('')}
          </div>
        </article>
        <article class="module-panel">
          <h3>加入合言葉設定</h3>
          <div class="kv-list">
            <div class="kv-row"><span>當日跑手合言葉</span><strong class="mono">C109-DAY${day.index}-RUN</strong></div>
            <div class="kv-row"><span>主聊天室授權</span><strong>啟用（自動加入展廳頻道）</strong></div>
            <div class="kv-row"><span>滯後推送通知</span><strong>Web Push 已訂閱 4 台裝置</strong></div>
          </div>
        </article>
      </div>
    `;
  }

  function renderScheduleView(ev, day) {
    return `
      <div class="ws-header-row">
        <div>
          <h1>日程與會場設定</h1>
          <p>每個活動日持有獨立時段、展廳、發布地圖、購買清單與聊天室。</p>
        </div>
      </div>
      <div class="module-cards-grid">
        ${ev.days
          .map(
            (d) => `
          <article class="module-panel">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <h3>${esc(d.label)} · <span class="mono">${esc(d.date)}</span></h3>
              <span class="status-badge status-badge--${d.id === day.id ? 'ok' : 'neutral'}">${d.id === day.id ? '目前檢視中' : '切換預覽'}</span>
            </div>
            <div class="kv-list">
              <div class="kv-row"><span>會場</span><strong>${esc(ev.venue)}</strong></div>
              <div class="kv-row"><span>活動時段</span><strong class="mono">${esc(d.hours)}</strong></div>
              <div class="kv-row"><span>展廳清單</span><strong>${esc(d.halls.join('、'))}</strong></div>
              <div class="kv-row"><span>已掛載攤位任務</span><strong class="num">${d.tasks.length} 攤</strong></div>
            </div>
            <button type="button" class="btn-ghost" data-set-day="${d.id}">切換全域日程至 ${esc(d.label)}</button>
          </article>`
          )
          .join('')}
      </div>
    `;
  }

  function renderTeamView(team) {
    return `
      <div class="ws-header-row">
        <div>
          <h1>${esc(team.name)} · 團隊工作區</h1>
          <p>團隊持有活動與可複用的地圖模板目錄；正式成員可瀏覽活動目錄並確認加入。</p>
        </div>
        <button type="button" class="btn-primary" data-set-scope="event">進入 C109 活動工作區 ${icon('arrowRight', 15)}</button>
      </div>
      <div class="module-cards-grid">
        ${Object.values(DATA.events)
          .map(
            (ev) => `
          <article class="module-panel">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <h3>${esc(ev.name)}</h3>
              <span class="status-badge status-badge--${ev.statusLabel === '進行中' ? 'ok' : 'info'}">${esc(ev.statusLabel)}</span>
            </div>
            <p>${esc(ev.venue)} · 共 ${ev.days.length} 個活動日</p>
            <button type="button" class="btn-tonal" data-pick-event-and-open="${ev.id}">切換至此活動</button>
          </article>`
          )
          .join('')}
      </div>
    `;
  }

  function renderPersonalView() {
    return `
      <div class="ws-header-row">
        <div>
          <h1>個人工作台與本機外觀偏好</h1>
          <p>動態主題色與淺色／深色設定全數儲存於本機瀏覽器，不寫入雲端資料庫。</p>
        </div>
        <button type="button" class="btn-primary" data-set-scope="event">返回目前活動</button>
      </div>
      <div class="module-cards-grid">
        <article class="module-panel">
          <h3>本機主題偏好（即時同步）</h3>
          <div class="kv-list">
            <div class="kv-row"><span>目前風格變體</span><strong>風格 ${VARIANT_META[state.variant].code} · ${esc(VARIANT_META[state.variant].name)}</strong></div>
            <div class="kv-row"><span>動態主題色</span><strong>${esc(THEME_META[state.theme].label)}（${esc(THEME_META[state.theme].note)}）</strong></div>
            <div class="kv-row"><span>色彩模式</span><strong>${esc(MODE_META[state.mode])}（實際：${document.documentElement.dataset.resolvedMode === 'dark' ? '深色' : '淺色'}）</strong></div>
          </div>
        </article>
        <article class="module-panel">
          <h3>即將參加的活動</h3>
          <div class="kv-list">
            <div class="kv-row"><span>C109 冬コミ委託作戰</span><span class="status-badge status-badge--ok">進行中</span></div>
            <div class="kv-row"><span>M3-2026秋 音系即売会</span><span class="status-badge status-badge--info">準備中</span></div>
          </div>
        </article>
      </div>
    `;
  }

  /* ------------------------------------------------------------------------
     Render Prototype 2: Mobile Field Console + Redesigned Booth Detail Drawer
     ------------------------------------------------------------------------ */
  function renderMobileField() {
    const mount = document.getElementById('mobile-root');
    if (!mount) return;

    const ev = currentEvent();
    const day = currentDay();

    if (!day.tasks.some((t) => t.id === state.drawerTaskId)) {
      state.drawerTaskId = day.tasks[0]?.id || null;
    }

    const activeEl = document.activeElement;
    const hadMfSearchFocus = activeEl && activeEl.id === 'mf-search-input';
    const mfSelStart = hadMfSearchFocus ? activeEl.selectionStart : null;

    const filtered = filterTasks(day.tasks, state.mfHall, state.mfFilter, state.mfSearch);
    const drawerTask = day.tasks.find((t) => t.id === state.drawerTaskId) || day.tasks[0];
    const doneNum = day.tasks.filter((t) => t.status === 'done' || t.status === 'unavailable').length;

    const headerHallText = state.mfHall === 'all' ? '全部展廳' : state.mfHall;

    mount.innerHTML = `
      <!-- Compact Sticky Mobile Field Header -->
      <header class="mf-header">
        <div class="mf-header__row">
          <button type="button" class="mf-event-pill" data-cycle-mf-hall="true" title="點擊切換展廳範圍">
            <span class="live-dot" style="background:var(--accent);box-shadow:0 0 0 3px var(--accent-soft);"></span>
            <span>${esc(ev.name.split(' ')[0])} · ${esc(day.label)} · ${esc(headerHallText)}</span>
            ${icon('chevronDown', 13)}
          </button>
          <span class="mf-route-pill mono">
            ${icon('route', 12)} ${doneNum}/${day.tasks.length} 攤
          </span>
        </div>

        ${
          state.mfTab === 'todo'
            ? `
          <div class="mf-search-row">
            <label class="mf-search">
              ${icon('search', 14)}
              <input
                id="mf-search-input"
                type="search"
                placeholder="搜尋攤位號、社團、商品名"
                value="${esc(state.mfSearch)}"
                aria-label="搜尋現場待辦"
              />
            </label>
            <button type="button" class="btn-tonal" style="height:36px;padding:0 10px;font-size:0.74rem;" data-toast-msg="已開啟「臨時追加訂單」底欄抽屜（原型示意）">
              ${icon('plus', 15)}
            </button>
          </div>

          <div class="mf-filter-strip" role="group" aria-label="手機現場快速篩選">
            ${[
              ['all', `全部 ${day.tasks.length}`],
              ['pending', `未購 ${day.tasks.filter((t) => t.status === 'pending').length}`],
              ['partial', `少貨 ${day.tasks.filter((t) => t.status === 'partial').length}`],
              ['deferred', `滯後 ${day.tasks.filter((t) => t.deferredLabel).length}`],
              ['mine', '指派給我'],
              ['done', '已完成'],
            ]
              .map(
                ([id, label]) => `
              <button type="button" class="mf-filter-pill num" data-mf-filter="${id}" aria-pressed="${state.mfFilter === id}">
                ${esc(label)}
              </button>`
              )
              .join('')}
          </div>`
            : ''
        }
      </header>

      <!-- Scrollable Field Content Area -->
      <div class="mf-body" id="mf-body">
        ${renderMobileTabBody(day, filtered)}
      </div>

      <!-- Bottom 5-Tab Bar -->
      <nav class="mf-tabbar" aria-label="手機現場底欄導航">
        ${[
          { id: 'todo', label: '待辦', icon: 'listTodo' },
          { id: 'map', label: '地圖', icon: 'map' },
          { id: 'recon', label: '對照', icon: 'receipt' },
          { id: 'chat', label: '聊天', icon: 'chat', badge: '2' },
          { id: 'settings', label: '設定', icon: 'sliders' },
        ]
          .map(
            (tab) => `
          <button type="button" class="mf-tab" data-mf-tab="${tab.id}" aria-current="${state.mfTab === tab.id ? 'page' : 'false'}">
            <span class="mf-tab__icon-pill">${icon(tab.icon, 17)}</span>
            <span>${tab.label}</span>
            ${tab.badge ? `<span class="mf-tab__dot mono">${tab.badge}</span>` : ''}
          </button>`
          )
          .join('')}
      </nav>

      <!-- Redesigned Booth Detail Bottom Drawer (Overlays Bottom Tab Bar!) -->
      <div class="mf-drawer-backdrop" data-open="${state.drawerOpen}" data-close-drawer="true"></div>
      <section
        class="mf-drawer"
        id="mf-drawer"
        data-open="${state.drawerOpen}"
        data-snap="${state.drawerSnap}"
        aria-label="攤位詳情抽屜"
        aria-hidden="${!state.drawerOpen}"
      >
        ${drawerTask ? renderMobileDrawerInner(ev, day, drawerTask) : ''}
      </section>
    `;

    if (hadMfSearchFocus) {
      const nextInput = document.getElementById('mf-search-input');
      if (nextInput) {
        nextInput.focus();
        if (mfSelStart != null) nextInput.setSelectionRange(mfSelStart, mfSelStart);
      }
    }

    bindDrawerGrabGesture();
    bindGalleryScrollTracking();
  }

  function renderMobileTabBody(day, filtered) {
    if (state.mfTab === 'map') {
      return `
        <div class="mf-mini-map">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong style="font-size:0.84rem;">${esc(day.halls[0])} · 互動攤位圖預覽</strong>
            <span class="status-badge status-badge--info">點格子開中檔抽屜</span>
          </div>
          <div class="mf-map-grid">
            ${day.tasks
              .map(
                (t) => `
              <button
                type="button"
                class="mf-map-booth mono ${t.status === 'done' ? 'mf-map-booth--done' : t.status === 'partial' ? 'mf-map-booth--partial' : ''}"
                data-open-drawer="${t.id}"
              >
                <span>${esc(t.boothCode)}</span>
                <small>${esc(t.circle)}</small>
              </button>`
              )
              .join('')}
          </div>
          <p style="font-size:0.73rem;color:var(--ink-muted);line-height:1.5;">
            點選任意攤位格子即於底欄上方平滑展開中檔詳情抽屜，露出的地圖區域保持可拖曳互動。
          </p>
        </div>
      `;
    }

    if (state.mfTab === 'recon') {
      const sum = daySummary(day);
      return `
        <div class="kpi-grid" style="grid-template-columns:1fr 1fr;">
          <div class="kpi-card">
            <span class="kpi-card__label"><span>本日實付</span></span>
            <strong class="kpi-card__value mono" style="font-size:1.04rem;">${formatYen(sum.actualTotal)}</strong>
          </div>
          <div class="kpi-card">
            <span class="kpi-card__label"><span>已知差額</span></span>
            <strong class="kpi-card__value mono" style="font-size:1.04rem;">${formatSignedYen(sum.knownDelta)}</strong>
          </div>
        </div>
        ${day.tasks
          .map((t) => {
            const m = taskMetrics(t);
            const st = statusMeta(t);
            return `
            <button type="button" class="recon-card" data-open-drawer="${t.id}" style="text-align:left;padding:11px 12px;gap:6px;">
              <div class="recon-card__head">
                <span class="mono" style="font-weight:800;font-size:0.86rem;">${esc(t.boothCode)} <span style="font-weight:600;color:var(--ink-secondary);">${esc(t.circle)}</span></span>
                <span class="status-badge status-badge--${st.cls}">${esc(st.label)}</span>
              </div>
              <div style="display:flex;justify-content:space-between;font-size:0.74rem;color:var(--ink-muted);" class="mono">
                <span>預算 ${formatYen(m.planned)}</span>
                <strong style="color:var(--ink);">實付 ${t.status === 'pending' ? '—' : formatYen(m.actual)}</strong>
              </div>
            </button>`;
          })
          .join('')}
      `;
    }

    if (state.mfTab === 'chat') {
      return `
        <div class="drawer-block">
          <div class="drawer-block__head">
            <span class="drawer-block__title">${esc(day.label)} 主聊天室 · ${day.onlineRunners.length} 人在線</span>
            <span class="status-badge status-badge--ok">連線正常</span>
          </div>
          <div class="comment-bubble">
            <div style="display:flex;justify-content:space-between;font-size:0.68rem;color:var(--ink-muted);">
              <strong style="color:var(--ink);">健太</strong><span class="mono">10:48</span>
            </div>
            <span><u>${esc(day.halls[0])}</u> <span class="mono">A-07a</span> 夜航社限購 2 本，價格調整為 ¥2,000。<span class="comment-mention">@美咲</span> 方便支援二排嗎？</span>
          </div>
          <div class="comment-bubble">
            <div style="display:flex;justify-content:space-between;font-size:0.68rem;color:var(--ink-muted);">
              <strong style="color:var(--ink);">千夏</strong><span class="mono">10:52</span>
            </div>
            <span><u>${esc(day.halls[0])}</u> <span class="mono">B-14</span> 隊伍移動偏慢，先掛 11:30 返攤提醒。</span>
          </div>
          <button type="button" class="btn-tonal" data-open-drawer="${day.tasks[0].id}" style="height:32px;font-size:0.74rem;">
            定位至 ${esc(day.tasks[0].boothCode)} 攤位詳情
          </button>
        </div>
      `;
    }

    if (state.mfTab === 'settings') {
      return `
        <div class="drawer-block">
          <div class="drawer-block__head">
            <span class="drawer-block__title">現場介面與外觀偏好（本機保存）</span>
          </div>
          <div class="kv-list">
            <div class="kv-row"><span>風格變體</span><strong>風格 ${VARIANT_META[state.variant].code}</strong></div>
            <div class="kv-row"><span>主題色</span><strong>${esc(THEME_META[state.theme].label)}</strong></div>
            <div class="kv-row"><span>詳情抽屜中檔高度</span><strong class="mono">42%（支援拖曳）</strong></div>
            <div class="kv-row"><span>手勢配置</span><strong>左滑滯後／少貨 · 單擊勾選完成</strong></div>
          </div>
        </div>
      `;
    }

    // Default: Redesigned Booth Todo List
    if (filtered.length === 0) {
      return `<div style="padding:36px 14px;text-align:center;color:var(--ink-muted);font-size:0.8rem;">此篩選條件下暫無攤位待辦。</div>`;
    }

    return filtered
      .map((task) => {
        const m = taskMetrics(task);
        const isDone = task.status === 'done' || task.status === 'unavailable';
        const isSwiped = state.mfSwipedTaskId === task.id;
        const itemLine = task.items
          .map((item) => `${item.name} ×${task.status === 'pending' ? item.origQty : item.fieldQty}`)
          .join(' / ');

        return `
        <article class="mf-card-wrap" data-swiped="${isSwiped}" data-mf-card="${task.id}">
          <!-- Revealed Swipe Rail (Preserving real Sokubuy swipe gesture skeleton) -->
          <div class="mf-swipe-rail" aria-hidden="${!isSwiped}">
            <button type="button" class="mf-swipe-action mf-swipe-action--warn" data-mf-quick-defer="${task.id}">
              ${icon('clock', 15)}<span>+30分返攤</span>
            </button>
            <button type="button" class="mf-swipe-action mf-swipe-action--danger" data-mf-quick-partial="${task.id}">
              ${icon('minus', 15)}<span>記少貨</span>
            </button>
            <button type="button" class="mf-swipe-action mf-swipe-action--accent" data-open-drawer="${task.id}">
              ${icon('pin', 15)}<span>開詳情</span>
            </button>
          </div>

          <!-- Card Face -->
          <div
            class="mf-card"
            data-priority="${task.priority}"
            data-status="${isDone ? 'done' : task.status}"
            data-active="${state.drawerOpen && state.drawerTaskId === task.id}"
          >
            <div class="mf-card__check-zone">
              <button
                type="button"
                class="mf-card__check"
                data-toggle-task-done="${task.id}"
                aria-pressed="${task.status === 'done'}"
                data-partial="${task.status === 'partial'}"
                aria-label="勾選完成 ${esc(task.boothCode)}"
              >
                ${task.status === 'partial' ? icon('minus', 15) : icon('check', 15)}
              </button>
            </div>

            <button type="button" class="mf-card__main" data-open-drawer="${task.id}">
              <div class="mf-card__hero">
                <span class="mf-card__booth-wrap">
                  <span class="mf-card__booth mono">${esc(task.boothCode)}</span>
                  <span class="mf-card__circle">${esc(task.circle)}</span>
                </span>
                <span class="mf-card__total mono">${formatYen(m.displayTotal)}</span>
              </div>
              <div class="mf-card__items">${esc(itemLine)}</div>
              <div class="mf-card__flags">
                <span class="mf-flag mf-flag--neutral">${esc(task.hall)}</span>
                ${
                  task.status === 'partial'
                    ? `<span class="mf-flag mf-flag--warn">${task.needsAllocation && !task.allocationResolved ? '少貨 · 待分配' : '少貨已記'}</span>`
                    : ''
                }
                ${task.status === 'unavailable' ? `<span class="mf-flag mf-flag--danger">完售無貨</span>` : ''}
                ${task.deferredLabel ? `<span class="mf-flag mf-flag--warn">${icon('clock', 10)} ${esc(task.deferredLabel)}</span>` : ''}
                ${m.hasPriceDiff ? `<span class="mf-flag mf-flag--warn">改價</span>` : ''}
                ${m.hasUnknownPrice ? `<span class="mf-flag mf-flag--info">價待現場</span>` : ''}
                <span class="mf-flag mf-flag--neutral">${esc(task.assignees.join('·'))}</span>
              </div>
            </button>

            <div class="mf-card__right">
              <button type="button" class="mf-thumb" data-open-lightbox-task="${task.id}" aria-label="查看 ${esc(task.boothCode)} 品書圖">
                ${createArtworkSvg(task.thumb, false)}
                <span class="mf-thumb__tag">${esc(task.thumb.badge || '品書')}</span>
              </button>
              <button type="button" class="mf-swipe-trigger" data-toggle-swipe="${task.id}" aria-label="預覽側滑快捷列">
                ${isSwiped ? '收起' : '側滑'}
              </button>
            </div>
          </div>
        </article>
      `;
      })
      .join('');
  }

  function renderMobileDrawerInner(ev, day, task) {
    const m = taskMetrics(task);
    const st = statusMeta(task);
    const noteIdx = Math.min(state.drawerNoteIndex, Math.max(0, task.customerNotes.length - 1));
    const activeNote = task.customerNotes[noteIdx];
    const outcome = task.status === 'unavailable' ? 'unavailable' : task.status === 'partial' ? 'partial' : 'purchased';

    return `
      <!-- Drag Handle + 3-Snap Height Switcher (低 / 中 42% / 高) -->
      <div class="mf-drawer__grab-area" id="mf-drawer-grab">
        <span class="mf-drawer__handle" aria-hidden="true"></span>
        <div class="mf-snap-pills" role="group" aria-label="抽屜高度檔位">
          <button type="button" class="mf-snap-pill" data-drawer-snap="low" aria-pressed="${state.drawerSnap === 'low'}">精簡低檔</button>
          <button type="button" class="mf-snap-pill" data-drawer-snap="mid" aria-pressed="${state.drawerSnap === 'mid'}">中檔</button>
          <button type="button" class="mf-snap-pill" data-drawer-snap="high" aria-pressed="${state.drawerSnap === 'high'}">展開高檔</button>
        </div>
      </div>

      <header class="mf-drawer__header">
        <div class="mf-drawer__title-col">
          <span class="mf-drawer__eyebrow">${esc(ev.venue)} · ${esc(task.hall)} · ${esc(day.label)}</span>
          <div class="mf-drawer__title">
            <span class="mf-drawer__code mono">${esc(task.boothCode)}</span>
            <span class="mf-drawer__circle">${esc(task.circle)}</span>
            <span class="status-badge status-badge--${st.cls}">${esc(st.label)}</span>
          </div>
        </div>
        <button type="button" class="mf-drawer__close" data-close-drawer="true" aria-label="關閉攤位詳情">
          ${icon('x', 16)}
        </button>
      </header>

      <div class="mf-drawer__content">
        <!-- Section 1: Editable Product Breakdown Table -->
        <section class="drawer-block" aria-label="商品明細與原位編輯">
          <div class="drawer-block__head">
            <span class="drawer-block__title">商品明細（點單價／數量即時微調）</span>
            <span class="mono" style="font-size:0.68rem;color:var(--ink-muted);">${task.items.length} 品項</span>
          </div>
          <table class="drawer-prod-table">
            <thead>
              <tr>
                <th>商品名</th>
                <th>單價</th>
                <th>實購</th>
              </tr>
            </thead>
            <tbody>
              ${task.items
                .map((item) => {
                  const priceChanged = item.origPrice != null && item.fieldPrice != null && item.origPrice !== item.fieldPrice;
                  const qtyChanged = item.origQty !== item.fieldQty;
                  return `
                  <tr>
                    <td>
                      <span class="drawer-prod-name">${esc(item.name)}</span>
                      ${item.note ? `<span class="drawer-prod-sub">${esc(item.note)}</span>` : ''}
                    </td>
                    <td class="drawer-prod-cell">
                      <button
                        type="button"
                        class="inline-val-btn mono ${priceChanged ? 'inline-val-btn--changed' : ''}"
                        data-bump-price="${task.id}:${item.id}"
                        title="點按切換現場價測試（+¥200 / 還原）"
                      >
                        ${formatYen(item.fieldPrice)}
                      </button>
                      ${priceChanged ? `<span class="orig-strike mono">原 ${formatYen(item.origPrice)}</span>` : ''}
                    </td>
                    <td class="drawer-prod-cell">
                      <div class="qty-inline-ctrl">
                        <button type="button" data-step-qty="${task.id}:${item.id}:-1" aria-label="減少實購數">−</button>
                        <span class="mono">${item.fieldQty}</span>
                        <button type="button" data-step-qty="${task.id}:${item.id}:1" aria-label="增加實購數">+</button>
                      </div>
                      ${qtyChanged ? `<span class="orig-strike mono">需 ${item.origQty}</span>` : ''}
                    </td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </section>

        <!-- Section 2: Quick Outcome & Actual Spend Bar -->
        <section class="drawer-outcome-bar" aria-label="購買結果與實付小計">
          <div class="drawer-spend-row">
            <div>
              <span style="display:block;font-size:0.67rem;color:var(--ink-muted);font-weight:600;">整攤合計實付</span>
              <strong class="drawer-spend-total mono">${formatYen(m.displayTotal)}</strong>
            </div>
            <div style="text-align:right;">
              <span class="drawer-spend-budget mono">原預算 ${formatYen(m.planned)}</span>
              ${
                m.delta != null
                  ? `<div class="mono" style="font-size:0.72rem;font-weight:700;color:${m.delta > 0 ? 'var(--warn-fg)' : 'var(--ok-fg)'};">差額 ${formatSignedYen(m.delta)}</div>`
                  : ''
              }
            </div>
          </div>

          <div class="outcome-seg" role="group" aria-label="購買結果狀態">
            <button type="button" data-set-outcome="${task.id}:done" data-outcome="purchased" aria-pressed="${outcome === 'purchased'}">買全</button>
            <button type="button" data-set-outcome="${task.id}:partial" data-outcome="partial" aria-pressed="${outcome === 'partial'}">少貨</button>
            <button type="button" data-set-outcome="${task.id}:unavailable" data-outcome="unavailable" aria-pressed="${outcome === 'unavailable'}">無貨</button>
          </div>

          ${
            task.needsAllocation && !task.allocationResolved && task.status === 'partial'
              ? `<div style="padding:7px 9px;border-radius:var(--r-xs);background:var(--warn-bg);color:var(--warn-fg);font-size:0.71rem;font-weight:600;line-height:1.45;">
                  同品少貨涉及 ${task.allocation.length} 位客戶（${task.allocation.map((a) => a.customer).join('、')}），已自動送往「對照 → 待分配」確認件數。
                </div>`
              : ''
          }

          <div class="drawer-cta-row">
            <button type="button" class="btn-primary" style="height:36px;font-size:0.78rem;" data-save-drawer="${task.id}">
              ${icon('check', 15)} 儲存購買收據
            </button>
            <button type="button" class="btn-ghost" style="height:36px;padding:0 10px;" data-toast-msg="已開啟實拍相機／相簿附件（原型示意）" aria-label="新增購買備註附圖">
              ${icon('camera', 15)}
            </button>
          </div>
        </section>

        <!-- Section 3: Per-Customer Order Notes Tabs -->
        ${
          task.customerNotes.length
            ? `
          <section class="drawer-block" aria-label="客戶訂單備註">
            <div class="drawer-block__head">
              <span class="drawer-block__title">訂單備註</span>
              <div class="note-tabs" role="tablist">
                ${task.customerNotes
                  .map(
                    (n, i) => `
                  <button type="button" role="tab" data-drawer-note="${i}" aria-selected="${i === noteIdx}">
                    ${esc(n.customer)}
                  </button>`
                  )
                  .join('')}
              </div>
            </div>
            <p class="note-body">${esc(activeNote.text)}</p>
          </section>`
            : ''
        }

        <!-- Section 4: Segmented Progress Gallery -->
        ${
          task.gallery.length
            ? `
          <section class="drawer-block" aria-label="品書與攤位圖庫">
            <div class="drawer-block__head">
              <span class="drawer-block__title">品書・商品・攤位圖庫</span>
              <span class="mono" style="font-size:0.66rem;color:var(--ink-muted);">${Math.min(state.drawerSlideIndex + 1, task.gallery.length)} / ${task.gallery.length}</span>
            </div>
            <div class="gallery-progress" id="drawer-gallery-progress">
              ${task.gallery.map((_, idx) => `<span data-current="${idx === state.drawerSlideIndex}"></span>`).join('')}
            </div>
            <div class="gallery-strip" id="drawer-gallery-strip">
              ${task.gallery
                .map(
                  (slide, idx) => `
                <button type="button" class="gallery-slide" data-open-lightbox-slide="${task.id}:${idx}">
                  <span class="gallery-slide__art">${createArtworkSvg(slide, true)}</span>
                  <span class="gallery-slide__cap">
                    <span>${esc(slide.caption)}</span>
                    <span style="color:var(--accent);">放大</span>
                  </span>
                </button>`
                )
                .join('')}
            </div>
          </section>`
            : ''
        }

        <!-- Section 5: Deferral & Team Comments -->
        <section class="drawer-block" aria-label="返攤滯後與評論">
          <div class="drawer-block__head">
            <span class="drawer-block__title">返攤滯後提醒</span>
            ${task.deferredLabel ? `<span class="status-badge status-badge--warn">${esc(task.deferredLabel)}</span>` : ''}
          </div>
          <div class="defer-pills">
            ${['+20分 返攤', '+30分 返攤', '13:00 補貨', '清除滯後']
              .map((label) => {
                const isClear = label === '清除滯後';
                const active = !isClear && task.deferredLabel === label;
                return `<button type="button" class="defer-pill" data-set-defer="${task.id}:${isClear ? '' : label}" aria-pressed="${active}">
                  ${esc(label)}
                </button>`;
              })
              .join('')}
          </div>
          ${
            task.comments.length
              ? task.comments
                  .map(
                    (c) => `
                <div class="comment-bubble">
                  <div style="display:flex;justify-content:space-between;font-size:0.67rem;color:var(--ink-muted);">
                    <strong style="color:var(--ink);">${esc(c.author)}</strong>
                    <span class="mono">${esc(c.time)}</span>
                  </div>
                  <span>${esc(c.text).replace(/@([\u4e00-\u9fffA-Za-z0-9_]+)/g, '<span class="comment-mention">@$1</span>')}</span>
                </div>`
                  )
                  .join('')
              : `<p style="font-size:0.73rem;color:var(--ink-muted);">尚無現場評論；提及 @隊友 將自動追加至此攤指派名單。</p>`
          }
        </section>
      </div>
    `;
  }

  /* ------------------------------------------------------------------------
     Interactive Lightbox, Drawer Drag Gesture & Gallery Tracking
     ------------------------------------------------------------------------ */
  function openLightbox(art, caption) {
    const box = document.getElementById('lab-lightbox');
    const card = document.getElementById('lab-lightbox-card');
    if (!box || !card) return;
    card.innerHTML = `
      <div class="lab-lightbox__head">
        <span>${esc(caption || art.title)}</span>
        <button type="button" class="mf-drawer__close" data-close-lightbox="true" aria-label="關閉圖片預覽">${icon('x', 16)}</button>
      </div>
      <div style="padding:14px;">
        <div style="border-radius:var(--r-md);overflow:hidden;border:1px solid var(--border-hairline);aspect-ratio:2/1;">
          ${createArtworkSvg(art, true)}
        </div>
      </div>
    `;
    box.hidden = false;
  }

  function closeLightbox() {
    const box = document.getElementById('lab-lightbox');
    if (box) box.hidden = true;
  }

  function bindDrawerGrabGesture() {
    const grab = document.getElementById('mf-drawer-grab');
    const drawer = document.getElementById('mf-drawer');
    if (!grab || !drawer) return;

    let startY = null;
    grab.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      startY = e.clientY;
      grab.setPointerCapture(e.pointerId);
    });
    grab.addEventListener('pointerup', (e) => {
      if (startY == null) return;
      const dy = e.clientY - startY;
      startY = null;
      const order = ['low', 'mid', 'high'];
      const cur = order.indexOf(state.drawerSnap);
      if (dy < -28 && cur < 2) {
        state.drawerSnap = order[cur + 1];
        renderMobileField();
      } else if (dy > 28) {
        if (cur > 0) {
          state.drawerSnap = order[cur - 1];
        } else {
          state.drawerOpen = false;
        }
        renderMobileField();
      }
    });
  }

  function bindGalleryScrollTracking() {
    const strip = document.getElementById('drawer-gallery-strip');
    const progress = document.getElementById('drawer-gallery-progress');
    if (!strip || !progress) return;
    strip.addEventListener(
      'scroll',
      () => {
        const slides = strip.querySelectorAll('.gallery-slide');
        if (slides.length < 2) return;
        const max = strip.scrollWidth - strip.clientWidth;
        const idx = max > 0 ? Math.round((strip.scrollLeft / max) * (slides.length - 1)) : 0;
        if (idx !== state.drawerSlideIndex) {
          state.drawerSlideIndex = idx;
          progress.querySelectorAll('span').forEach((bar, i) => {
            bar.dataset.current = String(i === idx);
          });
        }
      },
      { passive: true }
    );
  }

  function renderAll() {
    applyDesignSystem();
    renderWorkspace();
    renderMobileField();
  }

  function findTaskById(taskId) {
    for (const ev of Object.values(DATA.events)) {
      for (const day of ev.days) {
        const found = day.tasks.find((t) => t.id === taskId);
        if (found) return found;
      }
    }
    return null;
  }

  /* ------------------------------------------------------------------------
     Global Delegated Event Handlers (Zero Stale Listeners)
     ------------------------------------------------------------------------ */
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    // 1. Lab Controller Controls
    const viewBtn = target.closest('[data-set-view]');
    if (viewBtn) {
      state.view = viewBtn.dataset.setView;
      if (window.innerWidth <= 860 && state.mobileLabOpen) {
        state.mobileLabOpen = false;
        const bar = document.getElementById('lab-bar');
        if (bar) bar.dataset.expanded = 'false';
        const btn = document.getElementById('lab-mobile-toggle');
        if (btn) btn.setAttribute('aria-expanded', 'false');
      }
      savePrefs();
      applyDesignSystem();
      return;
    }

    const variantBtn = target.closest('[data-set-variant]');
    if (variantBtn) {
      state.variant = variantBtn.dataset.setVariant;
      savePrefs();
      applyDesignSystem();
      showToast(`已切換至風格 ${VARIANT_META[state.variant].code}：${VARIANT_META[state.variant].name}`);
      return;
    }

    const themeBtn = target.closest('[data-set-theme]');
    if (themeBtn) {
      state.theme = themeBtn.dataset.setTheme;
      savePrefs();
      applyDesignSystem();
      showToast(`主題色：${THEME_META[state.theme].label}（純本機偏好）`);
      return;
    }

    const modeBtn = target.closest('[data-set-mode]');
    if (modeBtn) {
      state.mode = modeBtn.dataset.setMode;
      savePrefs();
      applyDesignSystem();
      return;
    }

    if (target.closest('#lab-spec-toggle')) {
      state.specOpen = !state.specOpen;
      renderSpecDrawer();
      return;
    }

    if (target.closest('#lab-mobile-toggle')) {
      state.mobileLabOpen = !state.mobileLabOpen;
      const bar = document.getElementById('lab-bar');
      if (bar) bar.dataset.expanded = String(state.mobileLabOpen);
      const btn = document.getElementById('lab-mobile-toggle');
      if (btn) btn.setAttribute('aria-expanded', String(state.mobileLabOpen));
      return;
    }

    if (target.closest('#quick-toggle-sidebar') || target.closest('[data-toggle-sidebar]')) {
      if (window.innerWidth <= 1060) {
        state.mobileNavOpen = !state.mobileNavOpen;
      } else {
        state.sidebarCollapsed = !state.sidebarCollapsed;
        savePrefs();
      }
      renderWorkspace();
      return;
    }

    if (target.closest('#toggle-phone-width')) {
      state.phoneWidth = state.phoneWidth === 'standard' ? 'compact' : 'standard';
      applyDesignSystem();
      return;
    }

    if (target.closest('#open-sample-drawer') || target.closest('#guide-open-drawer')) {
      const day = currentDay();
      state.drawerTaskId = day.tasks[0]?.id || state.drawerTaskId;
      state.drawerOpen = true;
      state.drawerSnap = 'mid';
      state.drawerNoteIndex = 0;
      state.drawerSlideIndex = 0;
      renderMobileField();
      return;
    }

    // 2. Workspace Sidebar & Topbar Interactions
    if (target.closest('[data-open-mobile-nav]')) {
      state.mobileNavOpen = true;
      renderWorkspace();
      return;
    }

    if (target.closest('[data-close-mobile-nav]')) {
      state.mobileNavOpen = false;
      renderWorkspace();
      return;
    }

    const scopeBtn = target.closest('[data-set-scope]');
    if (scopeBtn) {
      state.scope = scopeBtn.dataset.setScope;
      state.contextMenuOpen = false;
      state.mobileNavOpen = false;
      renderWorkspace();
      return;
    }

    if (target.closest('[data-toggle-context-menu]')) {
      state.contextMenuOpen = !state.contextMenuOpen;
      renderWorkspace();
      return;
    }

    const pickEv = target.closest('[data-pick-event]') || target.closest('[data-pick-event-and-open]');
    if (pickEv) {
      const evId = pickEv.dataset.pickEvent || pickEv.dataset.pickEventAndOpen;
      state.eventId = evId;
      state.dayId = DATA.events[evId].days[0].id;
      state.scope = 'event';
      state.navTab = 'tasks';
      state.wsHall = 'all';
      state.mfHall = 'all';
      state.contextMenuOpen = false;
      state.mobileNavOpen = false;
      renderAll();
      showToast(`已切換活動：${DATA.events[evId].name}`);
      return;
    }

    const pickTeam = target.closest('[data-pick-team]');
    if (pickTeam) {
      state.teamId = pickTeam.dataset.pickTeam;
      state.contextMenuOpen = false;
      renderWorkspace();
      return;
    }

    if (target.closest('[data-enter-field]')) {
      state.mobileNavOpen = false;
      if (state.view === 'workspace') {
        state.view = 'mobile';
        savePrefs();
        applyDesignSystem();
      } else {
        document.getElementById('phone-device')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      showToast(`已進入「${currentDay().label}」手機現場端`);
      return;
    }

    const navBtn = target.closest('[data-set-nav]');
    if (navBtn) {
      state.scope = 'event';
      state.navTab = navBtn.dataset.setNav;
      state.mobileNavOpen = false;
      renderWorkspace();
      return;
    }

    const dayBtn = target.closest('[data-set-day]');
    if (dayBtn) {
      state.dayId = dayBtn.dataset.setDay;
      state.wsHall = 'all';
      state.mfHall = 'all';
      state.mfSwipedTaskId = null;
      state.drawerOpen = false;
      renderAll();
      showToast(`全域日程已聯動切換至 ${currentDay().label}（${currentDay().date}）`);
      return;
    }

    const wsHallBtn = target.closest('[data-ws-hall]');
    if (wsHallBtn) {
      state.wsHall = wsHallBtn.dataset.wsHall;
      renderWorkspace();
      return;
    }

    const wsStatusBtn = target.closest('[data-ws-status]');
    if (wsStatusBtn) {
      state.wsStatus = wsStatusBtn.dataset.wsStatus;
      renderWorkspace();
      return;
    }

    const reconQBtn = target.closest('[data-recon-queue]');
    if (reconQBtn) {
      state.reconQueue = reconQBtn.dataset.reconQueue;
      renderWorkspace();
      return;
    }

    // Toggle task completion checkbox (Synced between Workspace & Mobile Field!)
    const doneBtn = target.closest('[data-toggle-task-done]');
    if (doneBtn) {
      event.stopPropagation();
      const task = findTaskById(doneBtn.dataset.toggleTaskDone);
      if (task) {
        if (task.status === 'done') {
          task.status = 'pending';
          showToast(`已撤銷 ${task.boothCode} 完成狀態（保留既有收據資料）`);
        } else {
          task.status = 'done';
          task.buyer = task.buyer || '桐生';
          task.recorder = task.recorder || '桐生';
          for (const item of task.items) {
            if (item.fieldQty === 0) item.fieldQty = item.origQty;
          }
          showToast(`${task.boothCode} ${task.circle} 已標記買全完成`);
        }
        renderAll();
      }
      return;
    }

    // Select workspace task row
    const selectRow = target.closest('[data-select-ws-task]');
    if (selectRow) {
      state.selectedTaskId = selectRow.dataset.selectWsTask;
      renderWorkspace();
      return;
    }

    // Open task inside mobile drawer from workspace inspector
    const openMobileBtn = target.closest('[data-open-in-mobile]');
    if (openMobileBtn) {
      const id = openMobileBtn.dataset.openInMobile;
      state.drawerTaskId = id;
      state.drawerOpen = true;
      state.drawerSnap = 'mid';
      state.drawerNoteIndex = 0;
      state.drawerSlideIndex = 0;
      if (state.view === 'workspace') {
        state.view = 'mobile';
        savePrefs();
        applyDesignSystem();
      }
      renderMobileField();
      return;
    }

    // Allocation +/- & confirm
    const allocStep = target.closest('[data-alloc-step]');
    if (allocStep) {
      const [taskId, idxStr, deltaStr] = allocStep.dataset.allocStep.split(':');
      const task = findTaskById(taskId);
      const idx = Number(idxStr);
      const delta = Number(deltaStr);
      if (task && task.allocation?.[idx]) {
        const row = task.allocation[idx];
        row.allocated = Math.max(0, Math.min(row.requested, row.allocated + delta));
        renderWorkspace();
      }
      return;
    }

    const confirmAlloc = target.closest('[data-confirm-alloc]');
    if (confirmAlloc) {
      const task = findTaskById(confirmAlloc.dataset.confirmAlloc);
      if (task) {
        task.allocationResolved = true;
        renderAll();
        showToast(`已確認 ${task.boothCode} 客戶分配件數`);
      }
      return;
    }

    const freezeBtn = target.closest('[data-freeze-day]');
    if (freezeBtn) {
      const day = currentDay();
      day.frozen = !day.frozen;
      renderWorkspace();
      showToast(day.frozen ? `已凍結 ${day.label} 結算版本 v1` : `已解除 ${day.label} 結算凍結（示範）`);
      return;
    }

    // 3. Mobile Field Console Interactions
    if (target.closest('[data-cycle-mf-hall]')) {
      const day = currentDay();
      const opts = ['all', ...day.halls];
      state.mfHall = opts[(opts.indexOf(state.mfHall) + 1) % opts.length];
      renderMobileField();
      return;
    }

    const mfFilterBtn = target.closest('[data-mf-filter]');
    if (mfFilterBtn) {
      state.mfFilter = mfFilterBtn.dataset.mfFilter;
      renderMobileField();
      return;
    }

    const mfTabBtn = target.closest('[data-mf-tab]');
    if (mfTabBtn) {
      state.mfTab = mfTabBtn.dataset.mfTab;
      state.mfSwipedTaskId = null;
      renderMobileField();
      return;
    }

    const toggleSwipeBtn = target.closest('[data-toggle-swipe]');
    if (toggleSwipeBtn) {
      event.stopPropagation();
      const id = toggleSwipeBtn.dataset.toggleSwipe;
      state.mfSwipedTaskId = state.mfSwipedTaskId === id ? null : id;
      renderMobileField();
      return;
    }

    const quickDefer = target.closest('[data-mf-quick-defer]');
    if (quickDefer) {
      const task = findTaskById(quickDefer.dataset.mfQuickDefer);
      if (task) {
        task.deferredLabel = '+30分 返攤';
        state.mfSwipedTaskId = null;
        renderAll();
        showToast(`${task.boothCode} 已設定 +30 分返攤提醒`);
      }
      return;
    }

    const quickPartial = target.closest('[data-mf-quick-partial]');
    if (quickPartial) {
      const task = findTaskById(quickPartial.dataset.mfQuickPartial);
      if (task) {
        task.status = 'partial';
        state.mfSwipedTaskId = null;
        state.drawerTaskId = task.id;
        state.drawerOpen = true;
        state.drawerSnap = 'mid';
        renderAll();
      }
      return;
    }

    const openDrawerBtn = target.closest('[data-open-drawer]');
    if (openDrawerBtn) {
      state.drawerTaskId = openDrawerBtn.dataset.openDrawer;
      state.drawerOpen = true;
      state.drawerSnap = 'mid';
      state.drawerNoteIndex = 0;
      state.drawerSlideIndex = 0;
      state.mfSwipedTaskId = null;
      renderMobileField();
      return;
    }

    if (target.closest('[data-close-drawer]')) {
      state.drawerOpen = false;
      renderMobileField();
      return;
    }

    const snapBtn = target.closest('[data-drawer-snap]');
    if (snapBtn) {
      state.drawerSnap = snapBtn.dataset.drawerSnap;
      renderMobileField();
      return;
    }

    const bumpPriceBtn = target.closest('[data-bump-price]');
    if (bumpPriceBtn) {
      const [taskId, itemId] = bumpPriceBtn.dataset.bumpPrice.split(':');
      const task = findTaskById(taskId);
      const item = task?.items.find((i) => i.id === itemId);
      if (item) {
        if (item.fieldPrice == null) {
          item.fieldPrice = 1000;
        } else if (item.origPrice != null && item.fieldPrice === item.origPrice) {
          item.fieldPrice = item.origPrice + 200;
        } else {
          item.fieldPrice = item.origPrice ?? 1000;
        }
        if (task.status === 'pending') task.status = 'partial';
        renderAll();
        showToast(`已更新「${item.name}」現場單價為 ${formatYen(item.fieldPrice)}`);
      }
      return;
    }

    const stepQtyBtn = target.closest('[data-step-qty]');
    if (stepQtyBtn) {
      const [taskId, itemId, dStr] = stepQtyBtn.dataset.stepQty.split(':');
      const task = findTaskById(taskId);
      const item = task?.items.find((i) => i.id === itemId);
      if (item) {
        item.fieldQty = Math.max(0, Math.min(20, item.fieldQty + Number(dStr)));
        const allZero = task.items.every((i) => i.fieldQty === 0);
        const anyShort = task.items.some((i) => i.fieldQty < i.origQty);
        task.status = allZero ? 'unavailable' : anyShort ? 'partial' : 'done';
        renderAll();
      }
      return;
    }

    const outcomeBtn = target.closest('[data-set-outcome]');
    if (outcomeBtn) {
      const [taskId, nextStatus] = outcomeBtn.dataset.setOutcome.split(':');
      const task = findTaskById(taskId);
      if (task) {
        task.status = nextStatus;
        if (nextStatus === 'done') {
          task.items.forEach((i) => {
            i.fieldQty = i.origQty;
          });
        } else if (nextStatus === 'unavailable') {
          task.items.forEach((i) => {
            i.fieldQty = 0;
          });
        }
        renderAll();
      }
      return;
    }

    const saveDrawerBtn = target.closest('[data-save-drawer]');
    if (saveDrawerBtn) {
      const task = findTaskById(saveDrawerBtn.dataset.saveDrawer);
      if (task) {
        task.buyer = task.buyer || '桐生';
        task.recorder = task.recorder || '桐生';
        if (task.status === 'pending') task.status = 'done';
        state.drawerOpen = false;
        renderAll();
        showToast(`已儲存 ${task.boothCode} 購買收據並同步工作區`);
      }
      return;
    }

    const noteTab = target.closest('[data-drawer-note]');
    if (noteTab) {
      state.drawerNoteIndex = Number(noteTab.dataset.drawerNote);
      renderMobileField();
      return;
    }

    const deferBtn = target.closest('[data-set-defer]');
    if (deferBtn) {
      const [taskId, label] = deferBtn.dataset.setDefer.split(':');
      const task = findTaskById(taskId);
      if (task) {
        task.deferredLabel = label || null;
        renderAll();
        showToast(label ? `已設定 ${task.boothCode}：${label}` : `已清除 ${task.boothCode} 滯後提醒`);
      }
      return;
    }

    const lbTaskBtn = target.closest('[data-open-lightbox-task]');
    if (lbTaskBtn) {
      event.stopPropagation();
      const task = findTaskById(lbTaskBtn.dataset.openLightboxTask);
      if (task) openLightbox(task.gallery[0] || task.thumb, `${task.boothCode} ${task.circle} · 品書預覽`);
      return;
    }

    const lbSlideBtn = target.closest('[data-open-lightbox-slide]');
    if (lbSlideBtn) {
      const [taskId, idxStr] = lbSlideBtn.dataset.openLightboxSlide.split(':');
      const task = findTaskById(taskId);
      const slide = task?.gallery[Number(idxStr)];
      if (slide) openLightbox(slide, `${task.boothCode} · ${slide.caption}`);
      return;
    }

    if (target.closest('[data-close-lightbox]') || target.id === 'lab-lightbox') {
      closeLightbox();
      return;
    }

    const toastTrigger = target.closest('[data-toast-msg]');
    if (toastTrigger) {
      showToast(toastTrigger.dataset.toastMsg);
      return;
    }

    // Close context dropdown when clicking outside
    if (state.contextMenuOpen && !target.closest('.ws-context-card')) {
      state.contextMenuOpen = false;
      renderWorkspace();
    }
  });

  // Live Search Input Handling
  document.addEventListener('input', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.id === 'ws-search-input') {
      state.wsSearch = target.value;
      renderWorkspace();
    } else if (target.id === 'mf-search-input') {
      state.mfSearch = target.value;
      renderMobileField();
    }
  });

  // Horizontal Touch Swipe on Mobile Todo Cards
  let touchStartX = null;
  let touchStartY = null;
  let touchCardId = null;

  document.addEventListener(
    'touchstart',
    (e) => {
      const wrap = e.target instanceof Element ? e.target.closest('[data-mf-card]') : null;
      if (!wrap || e.touches.length !== 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      touchCardId = wrap.dataset.mfCard;
    },
    { passive: true }
  );

  document.addEventListener(
    'touchend',
    (e) => {
      if (touchStartX == null || !touchCardId || e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      const id = touchCardId;
      touchStartX = null;
      touchStartY = null;
      touchCardId = null;
      if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        state.mfSwipedTaskId = dx < 0 ? id : null;
        renderMobileField();
      }
    },
    { passive: true }
  );

  // Keyboard Accessibility (Escape closes lightbox, drawer, menus; Enter activates rows)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const lb = document.getElementById('lab-lightbox');
      if (lb && !lb.hidden) {
        closeLightbox();
        return;
      }
      if (state.drawerOpen) {
        state.drawerOpen = false;
        renderMobileField();
        return;
      }
      if (state.contextMenuOpen || state.mobileNavOpen) {
        state.contextMenuOpen = false;
        state.mobileNavOpen = false;
        renderWorkspace();
      }
    } else if ((e.key === 'Enter' || e.key === ' ') && e.target instanceof Element && e.target.matches('[data-select-ws-task]')) {
      e.preventDefault();
      state.selectedTaskId = e.target.dataset.selectWsTask;
      renderWorkspace();
    }
  });

  // Live System Theme Change Listener
  systemDarkMq.addEventListener('change', () => {
    if (state.mode === 'system') applyDesignSystem();
  });

  // Track sticky Lab Bar height so mobile full-bleed phone viewport & fixed drawer align flush
  const labBarEl = document.getElementById('lab-bar');
  let labBarRaf = 0;
  let lastLabBarH = -1;
  const syncLabBarHeight = () => {
    if (!labBarEl) return;
    cancelAnimationFrame(labBarRaf);
    labBarRaf = requestAnimationFrame(() => {
      const h = Math.round(labBarEl.getBoundingClientRect().height);
      if (h !== lastLabBarH) {
        lastLabBarH = h;
        document.documentElement.style.setProperty('--lab-bar-h', `${h}px`);
      }
    });
  };
  if (labBarEl && typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(syncLabBarHeight).observe(labBarEl);
  }
  window.addEventListener('resize', syncLabBarHeight, { passive: true });

  // Initial Mount
  renderAll();
  syncLabBarHeight();
})();
