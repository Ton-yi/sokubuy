import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      radius: ['ui-xs', 'ui-sm', 'ui-md', 'ui-lg', 'ui-xl', 'ui-pill', 'ui-cta', 'ui-sheet'],
      shadow: ['ui-card', 'ui-card-hover', 'ui-nav-active', 'ui-seg-active', 'ui-cta', 'ui-popup'],
      font: ['ui-sans', 'ui-mono'],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export type BaseClassName<State> = string | ((state: State) => string | undefined) | undefined;

export function mergeBaseClassName<State>(
  base: ClassValue,
  incoming: BaseClassName<State>,
): string | ((state: State) => string) {
  if (typeof incoming === 'function') {
    return (state: State) => cn(base, incoming(state));
  }
  return cn(base, incoming);
}
