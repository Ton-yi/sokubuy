import { useEffect, useId, useState } from 'react';
import { reusablePaths, useCrossDayBooths, type CrossDayContext } from '../CrossDayBoothSyncControls.tsx';
import type { CrossDayBoothCandidate } from '../../lib/task-entry.ts';
import type { TweetAiBoothMatch } from '../../lib/tweet-ai-autofill.ts';

type Selection = { key: string; session: object; days: string[]; source?: CrossDayBoothCandidate };

export function useAiCrossDayBooth(context: CrossDayContext | undefined, session: object | null,
  match: TweetAiBoothMatch | null, day: string | null, hallId: string,
  setters: { setDraftCircleName: (s: string) => void; setDraftBoothInfoUrl: (s: string) => void;
    setDraftBoothNotice: (s: string) => void; setIncludeBoothNotice: (b: boolean) => void;
    setCatalogUploadPref: (b: boolean) => void }) {
  const listId = useId();
  const [choice, setChoice] = useState<Selection>();
  const target = context?.lockedTarget ?? { day, hallId, boothId: match?.matched ? match.boothId : null, joined: !!match?.joinedBoothId };
  const key = JSON.stringify([target.day, target.hallId, target.boothId, target.joined, match?.joinedBoothId]);
  const current = choice?.key === key && choice.session === session ? choice : undefined;
  const { days, candidates } = useCrossDayBooths(session ? context : undefined, target);
  const ensureDay = context?.ensureDay;
  useEffect(() => {
    if (session && day) ensureDay?.(day);
  }, [session, day, ensureDay]);
  const selected = current?.days.filter(d => days.includes(d)) ?? [];
  const products = current?.source?.existingProducts ?? [];
  return {
    source: current?.source,
    products, listId,
    controls: {
      candidates, days, selected,
      onChange(next: string[]) {
        if (session) setChoice({ key, session, days: next, source: current?.source });
      },
      onUse(source: CrossDayBoothCandidate) {
        if (!session) return;
        setChoice({ key, session, source, days: selected });
        if (source.boothName) setters.setDraftCircleName(source.boothName);
        const url = source.boothInfoUrl || source.boothURL;
        if (url) setters.setDraftBoothInfoUrl(url);
        if (source.note?.text) {
          setters.setDraftBoothNotice(source.note.text);
          setters.setIncludeBoothNotice(true);
        }
        if (reusablePaths(source).length) setters.setCatalogUploadPref(false);
      },
    },
  };
}
