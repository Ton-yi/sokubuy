// Temporary bridge for the two pre-Wave-1 controls. Remove once FieldDeferral
// types its revision map explicitly and the icon picker supplies its own options type.
import type { JSX, RefObject } from 'react';
import type { BuiltinDeferralListId, FieldDeferralIcon } from './event-preferences.ts';

type RevisionSlots = Record<BuiltinDeferralListId, string | null> & Partial<Record<string, string | null>>;

declare module 'react' {
  // The legacy editor seeds both built-ins. A custom key has no revision until saved.
  function useRef<Slots extends RevisionSlots>(initialValue: Slots): RefObject<Slots & RevisionSlots>;
}

declare module '../components/FieldSettingsPrimitives.tsx' {
  // SegmentedRow only indexes labels for the two options it renders here.
  function SegmentedRow<Value extends FieldDeferralIcon>(props: {
    label: string;
    value: Value;
    options: readonly ['clock', 'pen'];
    labels: Record<'clock' | 'pen', string>;
    onChange: (icon: 'clock' | 'pen') => void;
  }): JSX.Element;
}
