import { Component, lazy, Suspense, useState, type ComponentType, type ReactNode } from 'react';
import { getFieldTranslator } from '../i18n/field.ts';
import { getLocale } from '../i18n/index.ts';

type Props = {
  children: ReactNode;
  onRetry?: () => void;
};

type State = {
  failed: boolean;
  attempt: number;
};

/**
 * Local Suspense + ErrorBoundary wrapper for lazy-loaded `#field` sheets/dialogs so
 * a transient offline/weak-network chunk load failure degrades to an inline retry card
 * instead of crashing the live field workspace.
 */
export class FieldLazySheetBoundary extends Component<Props, State> {
  state: State = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  private handleRetry = () => {
    this.props.onRetry?.();
    this.setState(prev => ({ failed: false, attempt: prev.attempt + 1 }));
  };

  render() {
    if (this.state.failed) {
      const t = getFieldTranslator(getLocale());
      return (
        <div className="field-error" role="alert">
          <p>{t('errRefreshFailed')}</p>
          <button type="button" className="secondary" onClick={this.handleRetry}>
            {t('retryAction')}
          </button>
        </div>
      );
    }
    return (
      <Suspense key={this.state.attempt} fallback={null}>
        {this.props.children}
      </Suspense>
    );
  }
}

export function createRetryableLazy<P extends object>(
  loader: () => Promise<{ default: ComponentType<P> }>,
) {
  let LazyComponent = lazy(loader);
  return function RetryableLazyComponent(props: P) {
    const [version, setVersion] = useState(0);
    return (
      <FieldLazySheetBoundary
        onRetry={() => {
          LazyComponent = lazy(loader);
          setVersion(v => v + 1);
        }}
      >
        <LazyComponent key={version} {...props} />
      </FieldLazySheetBoundary>
    );
  };
}
