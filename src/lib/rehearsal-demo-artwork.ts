export type RehearsalArtworkMotif =
  | 'book-set'
  | 'artbook'
  | 'acrylic'
  | 'vinyl-cd'
  | 'stationery'
  | 'calendar'
  | 'tapestry'
  | 'notebook'
  | 'badges'
  | 'zine'
  | 'freebie'
  | 'gallery';

export type CatalogPosterMenuLine = {
  name: string;
  price: string;
  tag?: string;
};

export type CatalogPosterOptions = {
  boothCode: string;
  hallTag: string;
  circleName: string;
  sheetTag: string;
  title: string;
  subtitle: string;
  priceLabel: string;
  accent: string;
  secondary?: string;
  tint: string;
  motif: RehearsalArtworkMotif;
  items: readonly CatalogPosterMenuLine[];
  footerNote: string;
};

export type ProductShotOptions = {
  boothCode: string;
  circleName: string;
  title: string;
  spec: string;
  priceLabel: string;
  badge: string;
  accent: string;
  secondary?: string;
  tint: string;
  motif: RehearsalArtworkMotif;
  angle?: 'front' | 'detail';
};

export type BoothPhotoOptions = {
  boothCode: string;
  hallTag: string;
  circleName: string;
  bannerTitle: string;
  caption: string;
  accent: string;
  secondary?: string;
  tint: string;
  motif: RehearsalArtworkMotif;
  joined?: boolean;
};

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function svgDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function clipText(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

function renderMotifIllustration(motif: RehearsalArtworkMotif, accent: string, secondary: string, tint: string): string {
  switch (motif) {
    case 'book-set':
      return [
        `<rect x="18" y="28" width="136" height="174" rx="14" fill="${secondary}" fill-opacity="0.16" stroke="${secondary}" stroke-width="2.5" />`,
        `<path d="M52 28 C52 2 120 2 120 28" fill="none" stroke="${secondary}" stroke-width="5" stroke-linecap="round" />`,
        `<rect x="34" y="48" width="104" height="134" rx="8" fill="#ffffff" stroke="${accent}" stroke-width="2" />`,
        `<rect x="44" y="58" width="84" height="62" rx="6" fill="${accent}" fill-opacity="0.88" />`,
        `<circle cx="72" cy="84" r="14" fill="#fde68a" /><path d="M98 70 L103 82 L116 84 L106 92 L108 104 L98 97 L88 104 L90 92 L80 84 L93 82 Z" fill="#ffffff" fill-opacity="0.92" />`,
        `<rect x="44" y="132" width="66" height="10" rx="5" fill="${accent}" fill-opacity="0.34" />`,
        `<rect x="44" y="150" width="84" height="16" rx="4" fill="${secondary}" fill-opacity="0.22" />`,
        `<rect x="122" y="72" width="76" height="122" rx="10" fill="#ffffff" stroke="${accent}" stroke-width="2.2" />`,
        `<rect x="132" y="84" width="56" height="68" rx="6" fill="${tint}" /><circle cx="160" cy="116" r="20" fill="${accent}" fill-opacity="0.24" />`,
        `<rect x="132" y="162" width="56" height="20" rx="4" fill="${accent}" />`,
      ].join('');
    case 'acrylic':
      return [
        `<ellipse cx="108" cy="190" rx="64" ry="16" fill="${accent}" fill-opacity="0.18" stroke="${accent}" stroke-width="2" />`,
        `<ellipse cx="108" cy="186" rx="46" ry="10" fill="#ffffff" stroke="${secondary}" stroke-width="1.8" />`,
        `<path d="M58 184 L66 36 C68 20 148 20 150 36 L158 184 Z" fill="#ffffff" fill-opacity="0.92" stroke="${accent}" stroke-width="2.8" />`,
        `<path d="M68 176 L75 46 C77 34 139 34 141 46 L148 176 Z" fill="${tint}" />`,
        `<circle cx="108" cy="86" r="24" fill="${accent}" fill-opacity="0.28" />`,
        `<path d="M80 148 Q108 118 136 148 L142 174 L74 174 Z" fill="${secondary}" fill-opacity="0.72" />`,
        `<circle cx="90" cy="64" r="4" fill="${accent}" /><circle cx="132" cy="70" r="3" fill="${secondary}" /><circle cx="126" cy="54" r="2.5" fill="${accent}" />`,
      ].join('');
    case 'artbook':
      return [
        `<rect x="26" y="24" width="152" height="176" rx="12" fill="${accent}" fill-opacity="0.14" stroke="${accent}" stroke-width="2.4" />`,
        `<rect x="42" y="16" width="144" height="178" rx="10" fill="#ffffff" stroke="${accent}" stroke-width="2.4" />`,
        `<rect x="42" y="16" width="18" height="178" rx="4" fill="${accent}" />`,
        `<rect x="74" y="34" width="96" height="92" rx="8" fill="${tint}" stroke="${secondary}" stroke-width="1.8" />`,
        `<circle cx="122" cy="74" r="26" fill="${secondary}" fill-opacity="0.75" />`,
        `<path d="M74 114 Q106 90 132 108 T170 100 L170 126 L74 126 Z" fill="${accent}" fill-opacity="0.65" />`,
        `<rect x="74" y="140" width="96" height="24" rx="5" fill="${accent}" fill-opacity="0.14" stroke="${accent}" stroke-dasharray="4 3" />`,
        `<rect x="84" y="172" width="76" height="8" rx="4" fill="${secondary}" fill-opacity="0.4" />`,
      ].join('');
    case 'vinyl-cd':
      return [
        `<circle cx="134" cy="108" r="68" fill="#1e1b2e" stroke="${accent}" stroke-width="3" />`,
        `<circle cx="134" cy="108" r="52" fill="none" stroke="#ffffff" stroke-opacity="0.16" stroke-width="2" />`,
        `<circle cx="134" cy="108" r="38" fill="none" stroke="#ffffff" stroke-opacity="0.12" stroke-width="2" />`,
        `<circle cx="134" cy="108" r="24" fill="${secondary}" /><circle cx="134" cy="108" r="6" fill="#ffffff" />`,
        `<rect x="18" y="36" width="118" height="144" rx="10" fill="#ffffff" stroke="${accent}" stroke-width="2.4" />`,
        `<rect x="28" y="48" width="98" height="88" rx="6" fill="${accent}" fill-opacity="0.86" />`,
        `<circle cx="62" cy="84" r="18" fill="${tint}" fill-opacity="0.88" /><circle cx="96" cy="106" r="12" fill="#ffffff" fill-opacity="0.4" />`,
        `<rect x="28" y="148" width="76" height="10" rx="5" fill="${accent}" fill-opacity="0.32" />`,
      ].join('');
    case 'stationery':
      return [
        `<rect x="24" y="34" width="52" height="156" rx="8" fill="#ffffff" stroke="${accent}" stroke-width="2.2" transform="rotate(-7 50 112)" />`,
        `<rect x="84" y="24" width="54" height="162" rx="8" fill="${tint}" stroke="${accent}" stroke-width="2.4" />`,
        `<rect x="142" y="36" width="52" height="154" rx="8" fill="#ffffff" stroke="${secondary}" stroke-width="2.2" transform="rotate(7 168 112)" />`,
        `<circle cx="111" cy="44" r="6" fill="${accent}" />`,
        `<rect x="96" y="64" width="30" height="72" rx="4" fill="${accent}" fill-opacity="0.22" stroke="${accent}" stroke-width="1.5" />`,
        `<circle cx="111" cy="100" r="12" fill="${secondary}" fill-opacity="0.72" />`,
        `<rect x="96" y="150" width="30" height="8" rx="4" fill="${accent}" fill-opacity="0.45" />`,
      ].join('');
    case 'calendar':
      return [
        `<rect x="24" y="44" width="168" height="148" rx="12" fill="#ffffff" stroke="${accent}" stroke-width="2.5" />`,
        `<rect x="24" y="44" width="168" height="36" rx="12" fill="${accent}" />`,
        `<rect x="24" y="66" width="168" height="14" fill="${accent}" />`,
        `<circle cx="58" cy="44" r="8" fill="#ffffff" stroke="${accent}" stroke-width="3" />`,
        `<circle cx="108" cy="44" r="8" fill="#ffffff" stroke="${accent}" stroke-width="3" />`,
        `<circle cx="158" cy="44" r="8" fill="#ffffff" stroke="${accent}" stroke-width="3" />`,
        `<rect x="38" y="92" width="140" height="52" rx="8" fill="${tint}" />`,
        `<path d="M38 134 L76 106 L108 124 L144 100 L178 134 L178 144 L38 144 Z" fill="${secondary}" fill-opacity="0.65" />`,
        `<circle cx="148" cy="108" r="10" fill="#fde68a" />`,
        `<g fill="${accent}" fill-opacity="0.26"><rect x="40" y="154" width="22" height="10" rx="3" /><rect x="69" y="154" width="22" height="10" rx="3" /><rect x="98" y="154" width="22" height="10" rx="3" /><rect x="127" y="154" width="22" height="10" rx="3" /><rect x="156" y="154" width="20" height="10" rx="3" /></g>`,
      ].join('');
    case 'tapestry':
      return [
        `<line x1="108" y1="12" x2="54" y2="34" stroke="${accent}" stroke-width="2.5" />`,
        `<line x1="108" y1="12" x2="162" y2="34" stroke="${accent}" stroke-width="2.5" />`,
        `<rect x="34" y="30" width="148" height="10" rx="5" fill="${accent}" />`,
        `<rect x="44" y="40" width="128" height="148" fill="#ffffff" stroke="${accent}" stroke-width="2.4" />`,
        `<rect x="52" y="48" width="112" height="132" fill="${tint}" />`,
        `<circle cx="128" cy="84" r="22" fill="${secondary}" fill-opacity="0.7" />`,
        `<path d="M52 140 Q86 112 118 136 T164 128 L164 180 L52 180 Z" fill="${accent}" fill-opacity="0.78" />`,
        `<rect x="34" y="188" width="148" height="10" rx="5" fill="${accent}" />`,
      ].join('');
    case 'notebook':
      return [
        `<rect x="38" y="22" width="140" height="176" rx="12" fill="${accent}" fill-opacity="0.9" />`,
        `<rect x="50" y="22" width="128" height="176" rx="10" fill="#ffffff" stroke="${accent}" stroke-width="2.5" />`,
        `<rect x="50" y="22" width="22" height="176" fill="${accent}" />`,
        `<line x1="86" y1="54" x2="162" y2="54" stroke="${accent}" stroke-opacity="0.25" stroke-width="2" />`,
        `<line x1="86" y1="78" x2="162" y2="78" stroke="${accent}" stroke-opacity="0.25" stroke-width="2" />`,
        `<line x1="86" y1="102" x2="162" y2="102" stroke="${accent}" stroke-opacity="0.25" stroke-width="2" />`,
        `<rect x="86" y="122" width="76" height="44" rx="8" fill="${tint}" stroke="${secondary}" stroke-width="1.8" />`,
        `<rect x="164" y="22" width="8" height="176" fill="${secondary}" fill-opacity="0.75" />`,
      ].join('');
    case 'badges':
      return [
        `<circle cx="72" cy="76" r="44" fill="#ffffff" stroke="${accent}" stroke-width="3" />`,
        `<circle cx="72" cy="76" r="34" fill="${accent}" fill-opacity="0.82" />`,
        `<circle cx="64" cy="66" r="10" fill="#ffffff" fill-opacity="0.55" />`,
        `<circle cx="146" cy="84" r="42" fill="#ffffff" stroke="${secondary}" stroke-width="3" />`,
        `<circle cx="146" cy="84" r="32" fill="${tint}" stroke="${secondary}" stroke-width="2" />`,
        `<polygon points="146,60 154,78 172,78 158,88 164,106 146,95 128,106 134,88 120,78 138,78" fill="${secondary}" fill-opacity="0.78" />`,
        `<circle cx="108" cy="154" r="42" fill="#ffffff" stroke="${accent}" stroke-width="3" />`,
        `<circle cx="108" cy="154" r="32" fill="${accent}" fill-opacity="0.22" />`,
        `<rect x="92" y="142" width="32" height="24" rx="6" fill="${accent}" />`,
      ].join('');
    case 'zine':
      return [
        `<rect x="26" y="26" width="150" height="170" rx="8" fill="${secondary}" fill-opacity="0.22" transform="rotate(-4 101 111)" />`,
        `<rect x="38" y="20" width="146" height="174" rx="8" fill="#ffffff" stroke="${accent}" stroke-width="2.6" />`,
        `<rect x="52" y="36" width="118" height="72" rx="6" fill="${accent}" fill-opacity="0.88" />`,
        `<circle cx="96" cy="72" r="24" fill="${secondary}" fill-opacity="0.65" />`,
        `<circle cx="126" cy="72" r="24" fill="#fde047" fill-opacity="0.55" />`,
        `<rect x="52" y="124" width="118" height="14" rx="4" fill="${accent}" fill-opacity="0.24" />`,
        `<rect x="52" y="148" width="84" height="12" rx="4" fill="${secondary}" fill-opacity="0.3" />`,
        `<rect x="52" y="168" width="102" height="10" rx="4" fill="${accent}" fill-opacity="0.18" />`,
      ].join('');
    case 'freebie':
      return [
        `<polygon points="24,42 108,24 108,186 24,196" fill="#ffffff" stroke="${accent}" stroke-width="2.4" />`,
        `<polygon points="108,24 192,42 192,196 108,186" fill="${tint}" stroke="${accent}" stroke-width="2.4" />`,
        `<rect x="40" y="54" width="52" height="44" rx="6" fill="${accent}" fill-opacity="0.24" />`,
        `<rect x="40" y="110" width="52" height="10" rx="4" fill="${accent}" fill-opacity="0.4" />`,
        `<rect x="40" y="128" width="44" height="8" rx="4" fill="${accent}" fill-opacity="0.24" />`,
        `<circle cx="150" cy="84" r="24" fill="${secondary}" fill-opacity="0.72" />`,
        `<rect x="124" y="124" width="52" height="34" rx="6" fill="#ffffff" stroke="${secondary}" stroke-width="1.6" />`,
      ].join('');
    case 'gallery':
      return [
        `<rect x="22" y="28" width="172" height="134" rx="10" fill="#ffffff" stroke="${accent}" stroke-width="3" />`,
        `<rect x="34" y="40" width="148" height="110" rx="6" fill="${tint}" />`,
        `<circle cx="82" cy="84" r="24" fill="${accent}" fill-opacity="0.72" />`,
        `<rect x="108" y="62" width="54" height="66" rx="6" fill="${secondary}" fill-opacity="0.62" />`,
        `<line x1="72" y1="162" x2="54" y2="198" stroke="${accent}" stroke-width="5" stroke-linecap="round" />`,
        `<line x1="144" y1="162" x2="162" y2="198" stroke="${accent}" stroke-width="5" stroke-linecap="round" />`,
        `<line x1="60" y1="184" x2="156" y2="184" stroke="${accent}" stroke-width="3.5" stroke-linecap="round" />`,
      ].join('');
  }
}

export function createCatalogPosterSvg(options: CatalogPosterOptions): string {
  const secondary = options.secondary ?? options.accent;
  const rows = options.items.slice(0, 3);
  const rowSvg = rows.map((item, idx) => {
    const y = 486 + idx * 66;
    return [
      `<rect x="32" y="${y}" width="496" height="54" rx="12" fill="#ffffff" stroke="${options.accent}" stroke-opacity="0.22" stroke-width="1.5" />`,
      `<circle cx="56" cy="${y + 27}" r="12" fill="${options.accent}" fill-opacity="0.14" />`,
      `<text x="56" y="${y + 32}" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="800" fill="${options.accent}">${idx + 1}</text>`,
      `<text x="80" y="${y + 25}" font-family="sans-serif" font-size="17" font-weight="700" fill="#18221e">${escapeXml(clipText(item.name, 19))}</text>`,
      item.tag
        ? `<text x="80" y="${y + 44}" font-family="sans-serif" font-size="12" fill="#64748b">${escapeXml(clipText(item.tag, 26))}</text>`
        : '',
      `<rect x="412" y="${y + 11}" width="102" height="32" rx="9" fill="${options.tint}" stroke="${options.accent}" stroke-opacity="0.4" />`,
      `<text x="463" y="${y + 32}" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="800" fill="${options.accent}">${escapeXml(item.price)}</text>`,
    ].join('');
  }).join('');

  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 760" width="560" height="760">',
    `<rect width="560" height="760" rx="22" fill="${options.tint}" />`,
    `<rect x="16" y="16" width="528" height="728" rx="18" fill="#ffffff" stroke="${options.accent}" stroke-opacity="0.28" stroke-width="2" />`,
    `<rect x="16" y="16" width="528" height="106" rx="18" fill="${options.accent}" />`,
    `<rect x="16" y="94" width="528" height="28" fill="${options.accent}" />`,
    `<rect x="34" y="34" width="128" height="28" rx="14" fill="#ffffff" fill-opacity="0.22" />`,
    `<text x="98" y="53" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700" fill="#ffffff">${escapeXml(clipText(options.hallTag, 12))}</text>`,
    `<text x="176" y="55" font-family="sans-serif" font-size="16" font-weight="700" fill="#ffffff" fill-opacity="0.92">${escapeXml(clipText(options.sheetTag, 16))}</text>`,
    `<text x="36" y="102" font-family="sans-serif" font-size="34" font-weight="800" fill="#ffffff">${escapeXml(options.boothCode)}</text>`,
    `<text x="524" y="98" text-anchor="end" font-family="sans-serif" font-size="22" font-weight="700" fill="#ffffff">${escapeXml(clipText(options.circleName, 14))}</text>`,
    `<rect x="32" y="142" width="496" height="252" rx="16" fill="${options.tint}" stroke="${options.accent}" stroke-opacity="0.22" stroke-width="1.5" />`,
    `<g transform="translate(46, 164)">${renderMotifIllustration(options.motif, options.accent, secondary, options.tint)}</g>`,
    `<rect x="284" y="164" width="110" height="28" rx="14" fill="${options.accent}" fill-opacity="0.14" />`,
    `<text x="339" y="183" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700" fill="${options.accent}">お品書き</text>`,
    `<text x="284" y="226" font-family="sans-serif" font-size="23" font-weight="800" fill="#18221e">${escapeXml(clipText(options.title, 11))}</text>`,
    options.title.length > 11
      ? `<text x="284" y="256" font-family="sans-serif" font-size="20" font-weight="700" fill="#2d3b35">${escapeXml(clipText(options.title.slice(11), 12))}</text>`
      : '',
    `<text x="284" y="294" font-family="sans-serif" font-size="14" fill="#475569">${escapeXml(clipText(options.subtitle, 17))}</text>`,
    `<rect x="284" y="318" width="218" height="52" rx="14" fill="${options.accent}" />`,
    `<text x="393" y="352" text-anchor="middle" font-family="sans-serif" font-size="24" font-weight="800" fill="#ffffff">${escapeXml(options.priceLabel)}</text>`,
    `<text x="36" y="424" font-family="sans-serif" font-size="15" font-weight="800" fill="${options.accent}">頒布ラインナップ / LINEUP</text>`,
    `<line x1="36" y1="436" x2="524" y2="436" stroke="${options.accent}" stroke-opacity="0.24" stroke-width="2" />`,
    `<text x="36" y="464" font-family="sans-serif" font-size="13" fill="#5b6963">${escapeXml(clipText(options.footerNote, 36))}</text>`,
    rowSvg,
    `<rect x="32" y="692" width="496" height="36" rx="10" fill="${options.tint}" />`,
    `<text x="48" y="715" font-family="sans-serif" font-size="12" font-weight="600" fill="${options.accent}">お釣り不要・現金対応</text>`,
    `<text x="512" y="715" text-anchor="end" font-family="sans-serif" font-size="12" fill="#64748b">ソクバイ · 品书演示图</text>`,
    '</svg>',
  ].join('');
  return svgDataUri(svg);
}

export function createProductShotSvg(options: ProductShotOptions): string {
  const secondary = options.secondary ?? options.accent;
  const rotate = options.angle === 'detail' ? ' transform="translate(152, 86) rotate(4 108 108) scale(1.06)"' : ' transform="translate(152, 88)"';
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 520" width="520" height="520">',
    `<rect width="520" height="520" rx="22" fill="${options.tint}" />`,
    `<rect x="16" y="16" width="488" height="488" rx="18" fill="#ffffff" stroke="${options.accent}" stroke-opacity="0.26" stroke-width="2" />`,
    `<rect x="32" y="32" width="456" height="304" rx="16" fill="${options.tint}" />`,
    `<circle cx="426" cy="96" r="56" fill="${options.accent}" fill-opacity="0.08" />`,
    `<circle cx="96" cy="284" r="46" fill="${secondary}" fill-opacity="0.1" />`,
    `<rect x="46" y="46" width="96" height="30" rx="15" fill="${options.accent}" />`,
    `<text x="94" y="66" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700" fill="#ffffff">${escapeXml(clipText(options.badge, 8))}</text>`,
    `<rect x="366" y="46" width="108" height="30" rx="15" fill="#ffffff" stroke="${options.accent}" stroke-opacity="0.3" />`,
    `<text x="420" y="66" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700" fill="${options.accent}">${escapeXml(options.boothCode)}</text>`,
    `<g${rotate}>${renderMotifIllustration(options.motif, options.accent, secondary, '#ffffff')}</g>`,
    `<text x="36" y="378" font-family="sans-serif" font-size="22" font-weight="800" fill="#18221e">${escapeXml(clipText(options.title, 18))}</text>`,
    `<text x="36" y="408" font-family="sans-serif" font-size="15" fill="#52605a">${escapeXml(clipText(options.spec, 28))}</text>`,
    `<rect x="36" y="428" width="144" height="46" rx="12" fill="${options.accent}" />`,
    `<text x="108" y="458" text-anchor="middle" font-family="sans-serif" font-size="22" font-weight="800" fill="#ffffff">${escapeXml(options.priceLabel)}</text>`,
    `<text x="484" y="452" text-anchor="end" font-family="sans-serif" font-size="14" font-weight="700" fill="#475569">${escapeXml(clipText(options.circleName, 14))}</text>`,
    `<text x="484" y="474" text-anchor="end" font-family="sans-serif" font-size="11" fill="#809089">ソクバイ · 单品实样示例</text>`,
    '</svg>',
  ].join('');
  return svgDataUri(svg);
}

export function createBoothPhotoSvg(options: BoothPhotoOptions): string {
  const secondary = options.secondary ?? options.accent;
  const tableX = options.joined ? 52 : 112;
  const tableW = options.joined ? 576 : 456;
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 440" width="680" height="440">',
    `<rect width="680" height="440" rx="20" fill="#eef2f0" />`,
    '<rect x="16" y="16" width="648" height="250" rx="14" fill="#f8faf9" stroke="#d5dfda" stroke-width="2" />',
    '<rect x="16" y="266" width="648" height="158" rx="14" fill="#dde5e0" />',
    `<rect x="34" y="30" width="128" height="30" rx="15" fill="#18221e" fill-opacity="0.78" />`,
    `<text x="98" y="50" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700" fill="#ffffff">摊位参考图</text>`,
    `<rect x="506" y="30" width="140" height="30" rx="15" fill="#ffffff" stroke="${options.accent}" stroke-opacity="0.35" />`,
    `<text x="576" y="50" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700" fill="${options.accent}">${escapeXml(clipText(options.hallTag, 12))}</text>`,
    // Hanging booth back poster
    `<line x1="256" y1="42" x2="256" y2="256" stroke="#94a3b8" stroke-width="5" stroke-linecap="round" />`,
    `<line x1="424" y1="42" x2="424" y2="256" stroke="#94a3b8" stroke-width="5" stroke-linecap="round" />`,
    `<rect x="266" y="52" width="148" height="186" rx="8" fill="#ffffff" stroke="${options.accent}" stroke-width="3" />`,
    `<rect x="274" y="60" width="132" height="122" rx="5" fill="${options.tint}" />`,
    `<g transform="translate(292, 66) scale(0.46)">${renderMotifIllustration(options.motif, options.accent, secondary, '#ffffff')}</g>`,
    `<rect x="274" y="190" width="132" height="40" rx="5" fill="${options.accent}" />`,
    `<text x="340" y="215" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="800" fill="#ffffff">${escapeXml(clipText(options.bannerTitle, 11))}</text>`,
    // Tabletop and cloth
    `<rect x="${tableX}" y="236" width="${tableW}" height="34" rx="8" fill="#ffffff" stroke="#cbd5e1" stroke-width="2" />`,
    `<rect x="${tableX + 8}" y="268" width="${tableW - 16}" height="126" rx="10" fill="${options.accent}" />`,
    `<rect x="${tableX + 22}" y="280" width="${tableW - 44}" height="102" rx="8" fill="#ffffff" fill-opacity="0.12" />`,
    // Stacked doujinshi & display stands on table
    `<rect x="${tableX + 34}" y="206" width="54" height="32" rx="4" fill="#ffffff" stroke="${options.accent}" stroke-width="2" />`,
    `<rect x="${tableX + 42}" y="212" width="38" height="14" rx="2" fill="${secondary}" fill-opacity="0.45" />`,
    `<rect x="${tableX + 104}" y="198" width="58" height="40" rx="4" fill="${options.tint}" stroke="${options.accent}" stroke-width="2" />`,
    `<rect x="${tableX + tableW - 150}" y="194" width="56" height="44" rx="5" fill="#ffffff" stroke="${secondary}" stroke-width="2" />`,
    `<rect x="${tableX + tableW - 82}" y="216" width="46" height="22" rx="6" fill="#334155" />`,
    // Official white booth code plate taped on table front
    `<rect x="242" y="294" width="196" height="68" rx="12" fill="#ffffff" stroke="#0f172a" stroke-opacity="0.15" stroke-width="2" />`,
    `<text x="340" y="330" text-anchor="middle" font-family="sans-serif" font-size="28" font-weight="900" fill="#0f172a">${escapeXml(options.boothCode)}</text>`,
    `<text x="340" y="352" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700" fill="${options.accent}">${escapeXml(clipText(options.circleName, 14))}</text>`,
    `<text x="340" y="414" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="600" fill="#475569">${escapeXml(clipText(options.caption, 38))}</text>`,
    '</svg>',
  ].join('');
  return svgDataUri(svg);
}
