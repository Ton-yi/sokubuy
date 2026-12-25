/** Wave F3 (v0.8.1) Japanese copy: map decision plain-copy, empty states, and cross-step prompt. */
import type { mapsV081F3Zh } from './maps-v081-f3-zh.ts';

export const mapsV081F3Ja: Record<keyof typeof mapsV081F3Zh, string> = {
  plainScopeEventDesc: 'このイベントのマップ：ここでの編集はこのイベントだけに反映され、チームライブラリは書き換わりません。',
  plainScopeLibraryDesc: 'チームマップライブラリ：次回以降のイベントでも再利用できます。適用するとイベント用の独立コピーが作られます。',
  plainSaveModeOverwriteDesc: '元のチームテンプレートを更新し、次回以降のイベントでも最新の配置を使えます。',
  plainSaveModeCreateDesc: '元のテンプレートはそのまま残し、新しいテンプレートとしてチームライブラリに追加します。',
  plainBoothFormatHeading: 'スペース番号の表記',
  plainBoothFormatAutoMatchNote: 'タスク取込時はどちらの表記でも自動判定されます。ここではマップ上の表示形式のみ決まります。',
  emptyHallTemplateValue: 'ホールの配置図またはテンプレートを用意すると、現地マップ上でスペースを選んで巡回できます。',
  emptyActivityMapValue: 'このイベントにホールマップを適用すると、メンバー全員がスマホ地図で現地チェックできます。',
  emptyActivityMapPrimaryMarket: 'マーケットから選ぶ',
  emptyActivityMapAltMarket: 'マーケットで探す',
  emptyActivityMapAltCreate: '画像から作成・手描き',
  crossStepApplyPrompt: '{target}に追加しました。このままイベントへ適用しますか？',
  crossStepApplyBtn: '今すぐ適用',
  crossStepLaterBtn: 'あとで',
};
