import type { ReactNode, RefObject } from 'react';
import {
  ArrowLeft, CircleCheck, Clock, EyeOff, ImageIcon, Info, MessageCircle, Minus, Package, Plus, ShoppingBag, StickyNote,
} from 'lucide-react';
import { FIELD_DETAIL_SECTION_LABELS, type FieldDetailSection } from '../lib/field-preferences.ts';
import { FieldSheet } from './live-field/FieldSheet.tsx';

export type FieldDetailPreviewSheetProps = {
  open: boolean;
  onClose: () => void;
  detailOrder: readonly FieldDetailSection[];
  hiddenDetailSections: readonly FieldDetailSection[];
  navigation?: RefObject<HTMLElement | null>;
  restoreTo?: HTMLElement | null;
};

const TOTAL_SECTIONS = Object.keys(FIELD_DETAIL_SECTION_LABELS).length;
const sectionIcon = { size: 15, strokeWidth: 2.25, 'aria-hidden': true } as const;

const SECTION_ICONS: Record<FieldDetailSection, ReactNode> = {
  goods: <Package {...sectionIcon} />,
  purchase: <ShoppingBag {...sectionIcon} />,
  notes: <StickyNote {...sectionIcon} />,
  images: <ImageIcon {...sectionIcon} />,
  comments: <MessageCircle {...sectionIcon} />,
  deferral: <Clock {...sectionIcon} />,
};

/* Static, local-only sample content. No network requests and no remote images. */
const SAMPLE_GOODS = [
  { name: '新刊套装（含特典纸袋）', quantity: 2, price: '¥2,000' },
  { name: '限定亚克力立牌', quantity: 1, price: '¥800' },
] as const;

function PreviewThumb({ label, variant }: { label: string; variant: 'catalog' | 'booth' }) {
  return <figure className="field-detail-preview-thumb" data-variant={variant}>
    <svg viewBox="0 0 64 48" aria-hidden="true" focusable="false">
      {variant === 'catalog'
        ? <>
          <rect x="10" y="7" width="20" height="28" rx="2.5" className="field-detail-preview-thumb-shape" />
          <rect x="34" y="9" width="20" height="4" rx="2" className="field-detail-preview-thumb-line" />
          <rect x="34" y="17" width="16" height="4" rx="2" className="field-detail-preview-thumb-line" />
          <rect x="34" y="25" width="18" height="4" rx="2" className="field-detail-preview-thumb-line" />
        </>
        : <>
          <rect x="8" y="22" width="48" height="16" rx="2.5" className="field-detail-preview-thumb-shape" />
          <path d="M8 22 L14 10 H50 L56 22 Z" className="field-detail-preview-thumb-line" />
          <circle cx="22" cy="30" r="3" className="field-detail-preview-thumb-dot" />
          <circle cx="42" cy="30" r="3" className="field-detail-preview-thumb-dot" />
        </>}
    </svg>
    <figcaption>{label}</figcaption>
  </figure>;
}

function SectionBody({ id }: { id: FieldDetailSection }) {
  switch (id) {
    case 'goods':
      return <ul className="field-detail-preview-goods">
        {SAMPLE_GOODS.map(item => <li key={item.name}>
          <span className="field-detail-preview-goods-name">{item.name}</span>
          <span className="field-detail-preview-stepper" aria-label={`数量 ${item.quantity}`}>
            <Minus size={12} strokeWidth={2.5} aria-hidden="true" />
            <b>×{item.quantity}</b>
            <Plus size={12} strokeWidth={2.5} aria-hidden="true" />
          </span>
          <span className="field-detail-preview-price">{item.price}</span>
        </li>)}
      </ul>;
    case 'purchase':
      return <div className="field-detail-preview-purchase">
        <span className="field-detail-preview-status" data-tone="success">
          <CircleCheck size={13} strokeWidth={2.5} aria-hidden="true" />已买到
        </span>
        <dl>
          <div><dt>实付金额</dt><dd className="field-detail-preview-price">¥2,800</dd></div>
          <div><dt>记录人</dt><dd>示例队员</dd></div>
        </dl>
      </div>;
    case 'notes':
      return <p className="field-detail-preview-text">优先确认新刊套装余量，若立牌售罄可直接结账</p>;
    case 'images':
      return <div className="field-detail-preview-thumbs">
        <PreviewThumb label="品书图示例" variant="catalog" />
        <PreviewThumb label="摊位图示例" variant="booth" />
      </div>;
    case 'comments':
      return <div className="field-detail-preview-comment">
        <span className="field-detail-preview-avatar" aria-hidden="true">示</span>
        <p>
          <small>示例队员 · 10:42</small>
          队列已推进至中段，预计 10 分钟内排到
        </p>
      </div>;
    case 'deferral':
      return <div className="field-detail-preview-deferral">
        <Clock size={16} strokeWidth={2.25} aria-hidden="true" />
        <span><strong>预计 12:30 返摊</strong><small>提前 10 分钟提醒</small></span>
      </div>;
    default:
      return null;
  }
}

export function FieldDetailPreviewSheet({ open, onClose, detailOrder, hiddenDetailSections, navigation, restoreTo }: FieldDetailPreviewSheetProps) {
  if (!open) return null;
  const visibleOrder = detailOrder.filter(id => !hiddenDetailSections.includes(id));
  return <FieldSheet stacked settingsList
    title="详情区块简易预览"
    label="示例摊位 · 东A-12a 月见工坊"
    closeLabel="关闭简易预览，返回区块设置"
    restoreTo={restoreTo ?? null}
    navigation={navigation}
    dragBody
    close={() => { onClose(); return true; }}>
    <div className="field-settings-subpage field-detail-preview">
      <p className="field-detail-preview-banner" role="status">
        <Info size={14} strokeWidth={2.25} aria-hidden="true" />
        <span>纯示例预览（不读取或修改云端数据）· 显示 {visibleOrder.length}/{TOTAL_SECTIONS} 个区块</span>
      </p>
      {visibleOrder.length === 0
        ? <div className="field-detail-preview-empty">
          <EyeOff size={22} strokeWidth={2} aria-hidden="true" />
          <p>当前已隐藏全部 {TOTAL_SECTIONS} 个详情区块，返回设置可重新开启任意区块。</p>
        </div>
        : <ol className="field-detail-preview-list" aria-label="详情区块显示顺序">
          {visibleOrder.map((id, index) => <li key={id} className="field-detail-preview-card" data-section={id}>
            <header className="field-detail-preview-card-head">
              <span className="field-detail-preview-index" aria-hidden="true">{index + 1}</span>
              <span className="field-detail-preview-card-icon">{SECTION_ICONS[id]}</span>
              <h3>{FIELD_DETAIL_SECTION_LABELS[id]}</h3>
            </header>
            <SectionBody id={id} />
          </li>)}
        </ol>}
      <button type="button" className="field-detail-preview-back" onClick={onClose}>
        <ArrowLeft size={16} strokeWidth={2.25} aria-hidden="true" />返回区块设置
      </button>
    </div>
  </FieldSheet>;
}
