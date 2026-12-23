import { createScopedTranslator, useLocale, type SupportedLocale } from './index.ts';
import { loginZh, type LoginMessageKey } from './login-zh.ts';
import { loginJa } from './login-ja.ts';
import { loginEn } from './login-en.ts';

const translateLogin = createScopedTranslator(loginZh, { ja: loginJa, en: loginEn });

const directJoinZh = {
  sectionAria: '凭合言葉直达加入',
  eyebrow: 'DIRECT JOIN · 凭合言葉直达加入',
  scopeTeam: '团队',
  scopeEvent: '整场活动',
  scopeDay: '活动单日',
  headingTeam: '受邀加入团队',
  headingEvent: '受邀加入活动',
  headingDay: '受邀加入活动单日',
  signedOutDesc: '已识别直达加入链接。先在下方登录或注册你的ソクバイ账号，登录后将自动回到此处确认加入。',
  signedInDesc: '确认下方显示名与合言葉后即可加入，加入角色完全由管理者所设合言葉决定。',
  signedOutNote: '请先在下方使用 Google 或邮箱登录。登录完成后，无需重新打开链接，系统会自动恢复本次加入确认。',
  codeReadyBadge: '已自动带入合言葉',
  redirectFieldHint: '加入后将自动进入现场界面',
  targetLabel: '目标路径',
  dayPrefix: '第 {day} 天',
  displayNameLabel: '加入时使用的显示名',
  displayNamePlaceholder: '成员看到的名字',
  passphraseLabel: '合言葉',
  passphrasePlaceholder: '输入管理者提供的合言葉',
  submitButton: '确认加入',
  submitBusy: '正在加入…',
  dismissSignedOut: '收起此邀请',
  dismissSignedIn: '暂不加入',
  serviceUnavailable: '账号服务暂时不可用，请稍后再试。',
  errorDisplayName: '请填写 1–80 个字符的显示名。',
  errorPassphrase: '请填写有效的合言葉（至少 6 字节）。',
  errorUnavailable: '暂时无法通过该合言葉加入。请核对链接与合言葉是否有效，或联系管理者。',
  errorRateLimited: '尝试次数较多，请 {seconds} 秒后再试。',
  errorRateLimitedGeneric: '尝试次数较多，请稍后再试。',
  errorNetwork: '加入结果尚未确认，请保留当前输入重试。',
} as const;

export type DirectJoinMessages = typeof directJoinZh;
export type DirectJoinMessageKey = keyof DirectJoinMessages;

const directJoinJa: Record<DirectJoinMessageKey, string> = {
  sectionAria: '合言葉リンクから参加',
  eyebrow: 'DIRECT JOIN · 合言葉リンクから参加',
  scopeTeam: 'チーム',
  scopeEvent: 'イベント全体',
  scopeDay: '開催日限定',
  headingTeam: 'チームへの参加リンク',
  headingEvent: 'イベントへの参加リンク',
  headingDay: '開催日限定の参加リンク',
  signedOutDesc: '参加リンクを読み込みました。下のフォームからソクバイにログインまたは新規登録すると、自動的にこの確認画面へ戻ります。',
  signedInDesc: '表示名と合言葉を確認して参加を確定してください。付与される権限は管理者が設定した合言葉により自動で決まります。',
  signedOutNote: 'まず下のフォームから Google またはメールアドレスでログインしてください。ログイン後、リンクを開き直さずにそのまま参加確認へ進めます。',
  codeReadyBadge: '合言葉を読み込み済み',
  redirectFieldHint: '参加後、自動的に現地モードへ移動します',
  targetLabel: '参加先',
  dayPrefix: '{day} 日目',
  displayNameLabel: '参加時の表示名',
  displayNamePlaceholder: 'メンバーに表示される名前',
  passphraseLabel: '合言葉',
  passphrasePlaceholder: '管理者から共有された合言葉を入力',
  submitButton: '参加を確定する',
  submitBusy: '参加処理中…',
  dismissSignedOut: 'この案内を閉じる',
  dismissSignedIn: '今は参加しない',
  serviceUnavailable: 'アカウントサービスに一時的に接続できません。しばらくしてから再度お試しください。',
  errorDisplayName: '表示名は 1〜80 文字で入力してください。',
  errorPassphrase: '有効な合言葉（6 バイト以上）を入力してください。',
  errorUnavailable: 'この合言葉では参加できませんでした。リンクや合言葉が有効か、管理者にご確認ください。',
  errorRateLimited: '試行回数が上限に達しました。{seconds} 秒後に再度お試しください。',
  errorRateLimitedGeneric: '試行回数が上限に達しました。しばらくしてから再度お試しください。',
  errorNetwork: '参加結果を確認できませんでした。入力を保持したまま再度お試しください。',
};

const directJoinEn: Record<DirectJoinMessageKey, string> = {
  sectionAria: 'Direct join via passphrase link',
  eyebrow: 'DIRECT JOIN · PASSPHRASE LINK',
  scopeTeam: 'Team',
  scopeEvent: 'Full Event',
  scopeDay: 'Single Day',
  headingTeam: 'Join Team via Link',
  headingEvent: 'Join Event via Link',
  headingDay: 'Join Event Day via Link',
  signedOutDesc: 'Direct join link detected. Sign in or create a Sokubuy account below to return here and confirm.',
  signedInDesc: 'Confirm your display name and passphrase below. Your assigned role is set automatically by the admin passphrase.',
  signedOutNote: 'Sign in below with Google or email first. After signing in, this join confirmation will resume automatically.',
  codeReadyBadge: 'Passphrase pre-filled',
  redirectFieldHint: 'Opens Field Mode automatically after joining',
  targetLabel: 'Target',
  dayPrefix: 'Day {day}',
  displayNameLabel: 'Display name',
  displayNamePlaceholder: 'Name shown to teammates',
  passphraseLabel: 'Passphrase',
  passphrasePlaceholder: 'Enter the passphrase from your admin',
  submitButton: 'Confirm Join',
  submitBusy: 'Joining…',
  dismissSignedOut: 'Dismiss invite',
  dismissSignedIn: 'Not now',
  serviceUnavailable: 'Account service is temporarily unavailable. Please try again shortly.',
  errorDisplayName: 'Enter a display name between 1 and 80 characters.',
  errorPassphrase: 'Enter a valid passphrase (at least 6 bytes).',
  errorUnavailable: 'Could not join with this passphrase. Verify the link and passphrase, or contact an admin.',
  errorRateLimited: 'Too many attempts. Please try again in {seconds}s.',
  errorRateLimitedGeneric: 'Too many attempts. Please try again shortly.',
  errorNetwork: 'Join status could not be confirmed. Keep your input and retry.',
};

const translateDirectJoin = createScopedTranslator(directJoinZh, { ja: directJoinJa, en: directJoinEn });

export function getLoginTranslator(locale: SupportedLocale) {
  return translateLogin(locale);
}

export function useLoginMessages() {
  const { locale, setLocale } = useLocale();
  const t = translateLogin(locale);
  return { locale, setLocale, t };
}

export function useDirectJoinMessages() {
  const { locale, setLocale } = useLocale();
  const t = translateDirectJoin(locale);
  return { locale, setLocale, t };
}

export type { LoginMessageKey };
