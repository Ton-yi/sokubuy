import { Component, useId, type ReactNode } from 'react';
import { AlertTriangle, Home, RefreshCw } from 'lucide-react';
import { Button } from '../ui/index.ts';
import {
  attemptChunkLoadRecovery,
  clearChunkReloadGuard,
  isChunkLoadError,
  shouldShowReturnWorkspace,
} from '../lib/chunk-load-recovery.ts';
import { useWorkspaceMessages } from '../i18n/workspace.ts';
import './route-error-boundary.css';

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
  const { t } = useWorkspaceMessages();
  const titleId = useId();
  const chunkError = isChunkLoadError(error);
  const scope = t(variant === 'panel' ? 'routeErrScopePanel' : 'routeErrScopePage');
  const Heading = variant === 'page' ? 'h1' : 'h2';
  const BadgeIcon = chunkError ? RefreshCw : AlertTriangle;
  const detail = chunkError ? '' : errorDetail(error).slice(0, 300);

  let description: string;
  if (reloading) description = t('routeErrReloading');
  else if (chunkError) description = t('routeErrChunkDesc', { scope });
  else description = t('routeErrGenericDesc', { scope });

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
          <Heading id={titleId} className="reb-title">{t('routeErrTitle')}</Heading>
          <p className="reb-description">{description}</p>
          {chunkError && !reloading && <p className="reb-hint">{t('routeErrChunkHint')}</p>}
          {detail && <details className="reb-detail">
            <summary>{t('routeErrTechDetails')}</summary>
            <code>{detail}</code>
          </details>}
          <div className="reb-actions">
            <Button variant="primary" onClick={onReload} disabled={reloading} loading={reloading}>
              {!reloading && <RefreshCw aria-hidden="true" className="reb-button-icon" />}
              {t('routeErrReloadPage')}
            </Button>
            {showReturnWorkspace && <Button variant="secondary" onClick={onReturnWorkspace} disabled={reloading}>
              <Home aria-hidden="true" className="reb-button-icon" />
              {t('routeErrBackWorkspace')}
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
