import type {
  ProductQuickPreset,
  ProductQuickPresetDraft,
  TeamProductQuickPresetsSnapshot,
} from '../lib/team-product-quick-presets.ts';

export type ProductQuickPresetScene = 'crisp' | 'expressive';

export type ProductQuickPresetBarProps = {
  /** Current product name string in the input field. */
  value: string;
  /** Ordered presets to render as quick-input buttons. */
  presets: readonly ProductQuickPreset[];
  /** Callback receiving the next product name after clicking a preset button. */
  onChange: (nextValue: string) => void;
  /** Disable all preset buttons (e.g. saving or demand locked). */
  disabled?: boolean;
  /** Whether to show the compact gear trigger for team owner/admin (always false on external #portal). */
  canManage?: boolean;
  /** Handler invoked when clicking the compact gear trigger. */
  onOpenManage?: () => void;
  /** Visual scene: desktop/management 'crisp' or mobile field/portal 'expressive'. */
  scene?: ProductQuickPresetScene;
  /** Compact density for tight headers like ManagedProductFields or TaskEntryPanel product title row. */
  compact?: boolean;
  /** Max length applied when concatenating prefix/suffix. Defaults to 300. */
  maxLength?: number;
  /** Optional extra CSS class name. */
  className?: string;
  /** Accessible group label. Defaults to '商品名快捷输入'. */
  ariaLabel?: string;
};

export type ProductQuickPresetDialogProps = {
  /** Dialog open state. */
  open: boolean;
  /** Controlled open-state change callback. */
  onOpenChange: (open: boolean) => void;
  /** Current persisted team presets. */
  presets: readonly ProductQuickPreset[];
  /** Optimistic concurrency revision (for display/refresh awareness). */
  revision: number;
  /** Save handler that persists the full ordered preset list and returns the updated snapshot. */
  onSave: (
    drafts: readonly ProductQuickPresetDraft[],
    operationId: string,
  ) => Promise<TeamProductQuickPresetsSnapshot>;
  /** Reload handler called when the user wants to fetch the latest server revision after a conflict. */
  onReload?: () => Promise<TeamProductQuickPresetsSnapshot | null>;
  /** Visual scene: 'crisp' (desktop) or 'expressive' (mobile). */
  scene?: ProductQuickPresetScene;
};
