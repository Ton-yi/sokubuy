import { createContext, useContext } from 'react';
import { formatBoothCodeForDisplay } from '../domain/booths.ts';

// Scope the display preference to a single event, including dialogs rendered through portals.
// Data, search keys and editable inputs always use the original codes.
export const BoothCodeDisplayContext = createContext<boolean | undefined>(undefined);

type Code = string | null | undefined;
const original = (code: Code) => code ?? '';
const compact = (code: Code) => formatBoothCodeForDisplay(code ?? '', false);
const hyphenated = (code: Code) => formatBoothCodeForDisplay(code ?? '', true);

export function useBoothCodeDisplay(override?: boolean) {
  const inherited = useContext(BoothCodeDisplayContext);
  const preference = override ?? inherited;
  // Standalone tools without an event (e.g. a saved checkpoint preview) retain the source spelling.
  return preference === undefined ? original : preference ? hyphenated : compact;
}
