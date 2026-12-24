import { useCallback, useId } from 'react';
import { Dices } from 'lucide-react';
import { useWorkspaceMessages, type WorkspaceTranslator } from '../../i18n/workspace.ts';
import { generateReadablePassphrase } from '../../lib/access-passphrase-ux.ts';
import { buildCleanWorkspaceUrl, inspectSlugInput, isValidRouteKey, type SlugInputStatus } from '../../lib/clean-routes.ts';
import { Button } from '../../ui/index.ts';
import { ClearInputButton, InputShell, PassphraseByteBadge } from '../access-passphrase-controls.tsx';
import '../access-passphrases.css';
import { SlugLivePreviewBar } from './EventStudioPreviewWidgets.tsx';

/* ---------- Wizard wording ---------- */

export const pickCopy = <T,>(locale: string, copy: Readonly<Record<'zh' | 'ja' | 'en', T>>): T =>
  copy[locale === 'ja' ? 'ja' : locale === 'en' ? 'en' : 'zh'];

/** Chinese UI says「暗号」, but the shared zh catalogue still uses the Japanese word. No-op once that is changed. */
export const cipherTerm = (text: string, locale: string): string =>
  (locale === 'zh-CN' ? text.replaceAll('合言葉', '暗号') : text);

export function useWizardMessages() {
  const { t: base, locale } = useWorkspaceMessages();
  const t = useCallback<WorkspaceTranslator>((key, params) => cipherTerm(base(key, params), locale), [base, locale]);
  return { t, locale };
}

/* ---------- Event short link ---------- */

type SlugCopy = {
  label: string;
  hint: string;
  teamIdNote: string;
  preview: string;
  problems: Readonly<Record<Exclude<SlugInputStatus, 'empty' | 'valid'>, string>>;
};

const SLUG_COPY: Readonly<Record<'zh' | 'ja' | 'en', SlugCopy>> = {
  zh: {
    label: '活动短链接（选填）',
    hint: '留空则使用自动链接，创建后可在活动设置中修改。',
    teamIdNote: '团队还没有设置短路径，链接中的团队部分会显示为编号。',
    preview: '活动链接预览',
    problems: {
      too_short: '至少需要 3 个字符。',
      too_long: '最多 32 个字符。',
      invalid_format: '只能使用英文字母、数字和连字符（-），且不能以连字符开头或结尾。',
      reserved: '这个词由系统保留，请换一个。',
    },
  },
  ja: {
    label: '短縮 URL（任意）',
    hint: '空欄なら自動のリンクを使います。作成後にイベント設定で変更できます。',
    teamIdNote: 'チームの短縮 URL が未設定のため、チーム部分は番号で表示されます。',
    preview: 'イベントリンクのプレビュー',
    problems: {
      too_short: '3 文字以上で入力してください。',
      too_long: '32 文字以内で入力してください。',
      invalid_format: '半角英数字とハイフン（-）だけを使えます。先頭と末尾にハイフンは使えません。',
      reserved: 'この語は予約されています。別の語を入力してください。',
    },
  },
  en: {
    label: 'Short link (optional)',
    hint: 'Leave blank to use an automatic link. You can change it later in event settings.',
    teamIdNote: 'Your team has no short path yet, so the link shows the team ID.',
    preview: 'Event link preview',
    problems: {
      too_short: 'Use at least 3 characters.',
      too_long: 'Use 32 characters or fewer.',
      invalid_format: 'Use only letters, digits and hyphens (-), and do not start or end with a hyphen.',
      reserved: 'This word is reserved. Choose another one.',
    },
  },
};

const slugProblem = (status: SlugInputStatus, copy: SlugCopy): string | null =>
  (status === 'empty' || status === 'valid' ? null : copy.problems[status]);

/** Issue line for the review checklist; null when the slug is blank or usable. */
export function slugIssueText(value: string, locale: string): string | null {
  const copy = pickCopy(locale, SLUG_COPY);
  const problem = slugProblem(inspectSlugInput(value).status, copy);
  return problem && `${copy.label}${locale === 'en' ? ': ' : '：'}${problem}`;
}

export function ActivityCreateSlugField({ teamId, teamSlug, value, onChange, disabled }: {
  teamId: string;
  teamSlug: string | null;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const { locale } = useWorkspaceMessages();
  const copy = pickCopy(locale, SLUG_COPY);
  const id = useId();
  const { normalized, status } = inspectSlugInput(value);
  const problem = slugProblem(status, copy);
  const teamKey = [teamSlug, teamId].find(isValidRouteKey);
  const url = status === 'valid' && teamKey ? buildCleanWorkspaceUrl({ teamKey, eventKey: normalized }) : '';

  return (
    <div className="activity-panel-field esu-slug-field">
      <label htmlFor={id}>{copy.label}</label>
      <div className="esu-slug-input" data-invalid={problem ? '' : undefined}>
        <span className="esu-slug-prefix" id={`${id}-prefix`}>skby.app/{teamSlug || 'team'}/</span>
        <input id={id} type="text" value={value} disabled={disabled} maxLength={64} placeholder="c109"
          autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          aria-invalid={problem ? true : undefined} aria-describedby={`${id}-prefix ${id}-note`}
          onChange={event => onChange(event.currentTarget.value)}
          onBlur={() => { if (value !== normalized) onChange(normalized); }} />
      </div>
      {url && <div className="esu-enter"><SlugLivePreviewBar fullUrl={url} slug={normalized} label={copy.preview} /></div>}
      <p id={`${id}-note`} className="activity-panel-help" data-tone={problem ? 'danger' : undefined}>
        {problem ?? (url && !teamSlug ? copy.teamIdNote : copy.hint)}
      </p>
    </div>
  );
}

/* ---------- Activity-wide passphrase ---------- */

/** `ActivityCreationPassphraseField` with the wizard's Chinese wording; same controls and behaviour. */
export function WizardPassphraseField({ value, pending, disabled, onChange }: {
  value: string;
  pending: boolean;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useWizardMessages();
  const id = useId();
  return (
    <div className="access-field access-create-field">
      <div className="access-field-head">
        <label htmlFor={id}>{t('accessFieldLabelOptional')}</label>
        {!pending && (
          <Button variant="ghost" size="sm" scene="crisp" disabled={disabled} onClick={() => onChange(generateReadablePassphrase())}>
            <Dices size={14} aria-hidden="true" />{t('accessRandomGenerate')}
          </Button>
        )}
      </div>
      <InputShell trailing={<>
        <PassphraseByteBadge value={value} />
        <ClearInputButton visible={Boolean(value) && !disabled} onClear={() => onChange('')} label={t('accessClearPassphraseAria')} />
      </>}>
        <input id={id} className="access-mono-input" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false}
          maxLength={128} value={value} disabled={disabled} aria-describedby={`${id}-hint`}
          placeholder={t(pending ? 'accessPlaceholderPending' : 'accessPlaceholderMinBytes')}
          onChange={event => onChange(event.currentTarget.value)} />
      </InputShell>
      <small id={`${id}-hint`}>{t(pending ? 'accessHintPending' : 'accessHintCreate')}</small>
    </div>
  );
}
