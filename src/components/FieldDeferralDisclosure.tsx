import { useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { animateDeferralDisclosure, type DeferralScroll } from './fieldDetailMotion.ts';

import { FieldSheetLayers } from './FieldSheetSubpanel.tsx';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';

export default function FieldDeferralDisclosure({ reveal, children }: { reveal?: boolean; children: ReactNode }) {
  const { t } = useFieldDeepMessages();
  const deferralSpace = useContext(FieldSheetLayers)?.deferralSpace;
  const [open, setOpen] = useState(Boolean(reveal));
  const id = useId();
  const section = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const memory = useRef<DeferralScroll>({ beforeOpen: null, lastFollowed: null });

  useLayoutEffect(() => { if (reveal) setOpen(true); }, [reveal]);
  useLayoutEffect(() => {
    const card = section.current;
    const region = body.current;
    const sheet = card?.closest<HTMLElement>('.field-sheet');
    const picker = region?.querySelector<HTMLElement>('.field-deferral-picker');
    if (!card || !region || !sheet || !picker) return;
    return animateDeferralDisclosure(card, region, sheet, picker, open, memory.current, deferralSpace?.current);
  }, [open, deferralSpace]);

  return <section ref={section} className="live-field-detail-defer field-deferral-disclosure">
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
      <ChevronRight size={16} aria-hidden="true" />{t('deferralDisclosureLabel')}
    </button>
    <div id={id} ref={body} className="field-deferral-reveal" inert={!open}>
      <div>{children}</div>
    </div>
  </section>;
}
