import {
  Bell, Bookmark, Calculator, CheckSquare, ClipboardList, Clock3, Compass, Flag, ListChecks, Map as MapIcon, MapPin,
  MessageCircle, Receipt, Route, Scale, Send, Sparkles, Star, Users, Zap, type LucideIcon,
} from 'lucide-react';
import { DEFAULT_FIELD_NAV_ICONS, type FieldNavIconKey, type FieldTab } from '../../lib/field-preferences.ts';

const GLYPHS: Record<FieldNavIconKey, LucideIcon> = {
  map: MapIcon,
  'clipboard-list': ClipboardList,
  'list-checks': ListChecks,
  'message-circle': MessageCircle,
  compass: Compass,
  'map-pin': MapPin,
  route: Route,
  flag: Flag,
  'check-square': CheckSquare,
  clock: Clock3,
  bookmark: Bookmark,
  star: Star,
  scale: Scale,
  receipt: Receipt,
  calculator: Calculator,
  users: Users,
  send: Send,
  bell: Bell,
  sparkles: Sparkles,
  zap: Zap,
};

/** Decorative icon of a bottom navigation button. A missing or unknown key falls back to the tab's own icon. */
export function FieldNavIcon({ tab, icon, size = 21, strokeWidth, className }: {
  tab: FieldTab;
  icon?: FieldNavIconKey | (string & {}) | null;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  const key = icon ?? '';
  const Glyph = GLYPHS[Object.hasOwn(GLYPHS, key) ? key as FieldNavIconKey : DEFAULT_FIELD_NAV_ICONS[tab]];
  return <Glyph size={size} strokeWidth={strokeWidth} className={className} aria-hidden="true" />;
}
