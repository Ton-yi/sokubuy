import { Component, useId, type ReactNode } from 'react';
import { AlertTriangle, Home, RefreshCw } from 'lucide-react';
import { Button } from '../ui/index.ts';
import {
  attemptChunkLoadRecovery,
  clearChunkReloadGuard,
  isChunkLoadError,
  shouldShowReturnWorkspace,
} from '../lib/chunk-load-recovery.ts';
import { useLocale, type SupportedLocale } from '../i18n/index.ts';
import './route-error-boundary.css';

/**
 * Kept inline (like LanguageSwitcher) so mounting RouteErrorBoundary in App.tsx
 * never pulls the full desktop workspace i18n catalog into the first-paint entry chunk.
 */
const ROUTE_ERROR_COPY: Readonly<Record<SupportedLocale, {
  title: string; scopePanel: string; scopePage: string; reloading: string;
  chunkDesc: (scope: string) => string; genericDesc: (scope: string) => string;
  chunkHint: string; techDetails: string; reloadPage: string; backWorkspace: string;
}>> = {
  'zh-CN': {
    title: '检测到新版本或界面加载异常',
    scopePanel: '这一模块',
    scopePage: '当前页面',
    reloading: '正在自动重新加载到最新版本，请稍候…',
    chunkDesc: scope => `应用刚刚完成更新，${scope}仍在使用旧版本的界面资源，部分内容未能载入。重新加载页面即可切换到最新版本，云端已保存的数据不受影响。`,
    genericDesc: scope => `${scope}在显示时遇到异常，已暂停这部分界面以免影响其他操作。重新加载页面通常即可恢复，云端已保存的数据不受影响。`,
    chunkHint: '若多次重新加载仍无法打开，请检查网络连接后再试。',
    techDetails: '技术详情',
    reloadPage: '重新加载页面',
    backWorkspace: '返回工作区',
  },
  ja: {
    title: '新しいバージョンがあるか、表示エラーが発生しました',
    scopePanel: 'この項目',
    scopePage: '現在のページ',
    reloading: '最新バージョンを自動で読み込み直しています。少しお待ちください…',
    chunkDesc: scope => `アプリが更新されましたが、${scope}では以前のバージョンの画面データが使われており、一部を読み込めませんでした。ページを再読み込みすると最新バージョンに切り替わります。クラウドに保存済みのデータに影響はありません。`,
    genericDesc: scope => `${scope}の表示中に問題が発生したため、ほかの操作に影響しないよう該当部分の表示を停止しました。通常はページを再読み込みすると復旧します。クラウドに保存済みのデータに影響はありません。`,
    chunkHint: '何度再読み込みしても開けない場合は、通信状態を確認してからもう一度お試しください。',
    techDetails: '技術的な詳細',
    reloadPage: 'ページを再読み込み',
    backWorkspace: 'ワークスペースに戻る',
  },
  en: {
    title: 'New version available or page failed to load',
    scopePanel: 'this section',
    scopePage: 'this page',
    reloading: 'Reloading the latest version. One moment…',
    chunkDesc: scope => `The app was just updated, but ${scope} is still using files from the previous version, so some content could not load. Reload the page to switch to the latest version. Data already saved to the cloud is not affected.`,
    genericDesc: scope => `Something went wrong while displaying ${scope}, so it was paused to keep the rest of the app working. Reloading the page usually fixes this. Data already saved to the cloud is not affected.`,
    chunkHint: 'If it still does not open after several reloads, check your connection and try again.',
    techDetails: 'Technical details',
    reloadPage: 'Reload page',
    backWorkspace: 'Back to workspace',
  },
};

export type RouteErrorBoundaryVariant = 'page' | 'panel';

export type RouteErrorFallbackProps = {
  error?: unknown;
  variant?: RouteErrorBoundaryVariant;
  showReturnWorkspace?: boolean;
  /** 首次分包失败已安排自动重新加载。 */
  reloading?: boolean;
  onReload?: () => void;
  onReturnWorkspace?: () => void;
};

function errorDetail(error: unknown): string {
  try {
    if (error instanceof Error) return error.message;
    if (typeof error === 'string') return error;
  } catch {
    // 无法读取的错误对象不显示技术详情。
  }
  return '';
}

/** 纯展示的恢复卡片，不读取 window，可直接用 renderToStaticMarkup 渲染。 */
export function RouteErrorFallback({
  error,
  variant = 'page',
  showReturnWorkspace = false,
  reloading = false,
  onReload,
  onReturnWorkspace,
}: RouteErrorFallbackProps) {
  const { locale } = useLocale();
  const copy = ROUTE_ERROR_COPY[locale];
  const titleId = useId();
  const chunkError = isChunkLoadError(error);
  const scope = variant === 'panel' ? copy.scopePanel : copy.scopePage;
  const Heading = variant === 'page' ? 'h1' : 'h2';
  const BadgeIcon = chunkError ? RefreshCw : AlertTriangle;
  const detail = chunkError ? '' : errorDetail(error).slice(0, 300);

  let description: string;
  if (reloading) description = copy.reloading;
  else if (chunkError) description = copy.chunkDesc(scope);
  else description = copy.genericDesc(scope);

  return (
    <div
      className="reb-root"
      data-ui-root=""
      data-variant={variant}
      data-tone={chunkError ? 'update' : 'error'}
      data-reloading={reloading ? '' : undefined}
    >
      <section className="reb-card" role="alert" aria-labelledby={titleId} aria-busy={reloading || undefined}>
        <span className="reb-badge" aria-hidden="true">
          <BadgeIcon className="reb-badge-icon" strokeWidth={2} />
        </span>
        <div className="reb-body">
          <Heading id={titleId} className="reb-title">{copy.title}</Heading>
          <p className="reb-description">{description}</p>
          {chunkError && !reloading && <p className="reb-hint">{copy.chunkHint}</p>}
          {detail && <details className="reb-detail">
            <summary>{copy.techDetails}</summary>
            <code>{detail}</code>
          </details>}
          <div className="reb-actions">
            <Button variant="primary" onClick={onReload} disabled={reloading} loading={reloading}>
              {!reloading && <RefreshCw aria-hidden="true" className="reb-button-icon" />}
              {copy.reloadPage}
            </Button>
            {showReturnWorkspace && <Button variant="secondary" onClick={onReturnWorkspace} disabled={reloading}>
              <Home aria-hidden="true" className="reb-button-icon" />
              {copy.backWorkspace}
            </Button>}
          </div>
        </div>
      </section>
    </div>
  );
}

export type RouteErrorBoundaryProps = {
  children: ReactNode;
  variant?: RouteErrorBoundaryVariant;
  /** 变更时自动重置错误状态（例如切换路由或活动）。 */
  resetKey?: string | number;
  /** 「返回工作区」的目标 hash，默认 #environment。 */
  fallbackHash?: string;
  /** 未传入时按当前 hash 自动判断。 */
  showReturnWorkspace?: boolean;
  onReload?: () => void;
  onReturnWorkspace?: () => void;
};

type RouteErrorBoundaryState = {
  hasError: boolean;
  error: unknown;
  reloading: boolean;
};

const initialState: RouteErrorBoundaryState = { hasError: false, error: undefined, reloading: false };

export class RouteErrorBoundary extends Component<RouteErrorBoundaryProps, RouteErrorBoundaryState> {
  state: RouteErrorBoundaryState = initialState;

  static getDerivedStateFromError(error: unknown): Partial<RouteErrorBoundaryState> {
    return { hasError: true, error, reloading: false };
  }

  componentDidCatch(error: unknown) {
    if (!isChunkLoadError(error)) return;
    // 首次失败保留完整 URL 自动重载一次；冷却期内已重载过则停留在恢复卡片。
    if (attemptChunkLoadRecovery()) this.setState({ reloading: true });
  }

  componentDidUpdate(prevProps: RouteErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) this.reset();
  }

  reset = () => {
    this.setState(initialState);
  };

  handleReload = () => {
    if (this.props.onReload) {
      this.props.onReload();
      return;
    }
    // 用户主动重载：清除自动重载记录，让新页面仍有一次自动恢复机会。
    clearChunkReloadGuard();
    this.setState({ reloading: true });
    window.location.reload();
  };

  handleReturnWorkspace = () => {
    if (this.props.onReturnWorkspace) {
      this.props.onReturnWorkspace();
      return;
    }
    this.reset();
    window.location.hash = this.props.fallbackHash ?? '#environment';
  };

  render() {
    if (!this.state.hasError) return this.props.children;
    const showReturnWorkspace = this.props.showReturnWorkspace ??
      (typeof window !== 'undefined' && shouldShowReturnWorkspace(window.location.hash));
    return (
      <RouteErrorFallback
        error={this.state.error}
        variant={this.props.variant ?? 'page'}
        showReturnWorkspace={showReturnWorkspace}
        reloading={this.state.reloading}
        onReload={this.handleReload}
        onReturnWorkspace={this.handleReturnWorkspace}
      />
    );
  }
}

export default RouteErrorBoundary;
