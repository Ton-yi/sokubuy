import type { mapsV080Zh } from './maps-v080-zh.ts';

export const mapsV080Ja: Record<keyof typeof mapsV080Zh, string> = {
  mgmtVenueSearchPlaceholder: '会場・ホール・テンプレート検索…',
  mgmtVenueSearchAria: 'チーム会場とテンプレートを絞り込む',
  mgmtVenueSearchClear: '検索をクリア',
  mgmtVenueGroupPinned: 'よく使う会場',
  mgmtVenueGroupAll: 'すべての会場',
  mgmtVenueGroupOther: 'その他の会場',
  mgmtVenuePinAria: '{name} をよく使う会場にピン留め',
  mgmtVenueUnpinAria: '{name} のピン留めを解除',
  mgmtVenueSearchEmpty: '「{query}」に一致する会場・テンプレートがありません',
  mgmtToolbarMoreActions: 'その他',
};
