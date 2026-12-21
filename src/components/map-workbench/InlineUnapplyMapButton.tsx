import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';
import type { HallRow } from '../../lib/event-maps.ts';
import type { UnapplyActivityMapResult } from '../../lib/map-management.ts';
import { useInlineConfirm } from '../useInlineConfirm.ts';

export type InlineUnapplyMapButtonProps = {
  hall: HallRow;
  eventDay: string | null;
  dayLabel?: string;
  mapName: string;
  disabled?: boolean;
  compact?: boolean;
  /**
   * Toolbar mode: the idle trigger is a bare trash icon (full wording stays in
   * `aria-label` / `title`); arming swaps it for a short red 「确认卸载」 pill.
   */
  iconOnly?: boolean;
  onUnapply: (
    hall: HallRow,
    eventDays: readonly (string | null)[],
    options?: { confirmUnmapTasks?: boolean; expectedTaskCount?: number },
  ) => Promise<UnapplyActivityMapResult>;
  onBusyChange?: (busy: boolean) => void;
};

export default function InlineUnapplyMapButton({
  hall,
  eventDay,
  dayLabel,
  mapName,
  disabled = false,
  compact = false,
  iconOnly = false,
  onUnapply,
  onBusyChange,
}: InlineUnapplyMapButtonProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const [pending, setPending] = useState(false);
  const [activeTaskCount, setActiveTaskCount] = useState<number | null>(null);
  const [inlineError, setInlineError] = useState('');

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    setActiveTaskCount(null);
    setInlineError('');
  }, [hall.id, eventDay, mapName]);

  async function executeUnapply(options?: { confirmUnmapTasks?: boolean; expectedTaskCount?: number }) {
    if (disabled || pending) return;
    setPending(true);
    setInlineError('');
    onBusyChange?.(true);
    try {
      const result = await onUnapply(hall, [eventDay], options);
      if (!mountedRef.current) return;
      if (!result.unapplied) {
        setActiveTaskCount(result.activeTaskCount);
      } else {
        setActiveTaskCount(null);
      }
    } catch (cause) {
      if (!mountedRef.current) return;
      setActiveTaskCount(null);
      setInlineError(cause instanceof Error ? cause.message : '取消套用活动地图失败，请重试。');
    } finally {
      if (mountedRef.current) setPending(false);
      onBusyChange?.(false);
    }
  }

  const confirm = useInlineConfirm({
    disabled: disabled || pending || activeTaskCount !== null,
    targetRef: rootRef,
    onConfirm: () => {
      void executeUnapply();
    },
  });

  const expanded = activeTaskCount !== null;
  const hasError = Boolean(inlineError);
  // Toolbar mode keeps the label short so the armed pill still fits a 360px card row.
  const label = pending
    ? (iconOnly ? '卸载中…' : '正在取消套用…')
    : confirm.armed
      ? (iconOnly ? '确认卸载' : '确认删除此活动地图')
      : '取消套用';
  const showsLabel = !iconOnly || pending || confirm.armed;

  return (
    <div
      ref={rootRef}
      className={`map-unapply-control${compact ? ' is-compact' : ''}${iconOnly ? ' is-icon-only' : ''}`}
      data-expanded={expanded || undefined}
      data-has-error={hasError || undefined}
    >
      {activeTaskCount === null && (
        <button
          type="button"
          className={`map-management-link map-management-danger map-unapply-trigger${confirm.armed ? ' is-armed' : ''}`}
          data-armed={confirm.armed || undefined}
          data-pending={pending || undefined}
          data-tool={iconOnly ? (showsLabel ? 'pill' : 'icon') : undefined}
          disabled={disabled || pending}
          aria-label={confirm.armed
            ? `确认删除此活动地图 ${mapName}`
            : `取消套用活动地图 ${mapName}（保留展厅并退回未配图状态）`}
          title={confirm.armed ? '再次点击确认取消套用' : '取消套用：保留展厅，仅卸载已套用的活动地图'}
          onClick={() => {
            setInlineError('');
            confirm.press();
          }}
        >
          <Trash2 size={14} aria-hidden="true" />
          {showsLabel && <span className="map-unapply-trigger-label">{label}</span>}
        </button>
      )}

      {activeTaskCount !== null && (
        <div className="map-unapply-callout" role="status">
          <div className="map-unapply-callout-copy">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>
              当前展厅{dayLabel ? `（${dayLabel}）` : ''}仍有 <strong>{activeTaskCount}</strong> 项未实购待办任务。
              取消套用后将保留于本展厅当天，并转为未映射摊位状态（原摊位号文本保留备查）。
            </span>
          </div>
          <div className="map-unapply-callout-actions">
            <button
              type="button"
              className="map-management-button"
              disabled={disabled || pending}
              onClick={() => setActiveTaskCount(null)}
            >
              取消
            </button>
            <button
              type="button"
              className="map-management-button map-management-danger is-danger"
              disabled={disabled || pending}
              onClick={() => void executeUnapply({ confirmUnmapTasks: true, expectedTaskCount: activeTaskCount })}
            >
              {pending ? '正在取消套用…' : `保留 ${activeTaskCount} 项待办并取消套用`}
            </button>
          </div>
        </div>
      )}

      {inlineError && (
        <div className="map-unapply-error" role="alert">
          <span>{inlineError}</span>
          <button
            type="button"
            className="map-management-icon"
            aria-label="关闭取消套用提示"
            title="关闭提示"
            onClick={() => setInlineError('')}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
