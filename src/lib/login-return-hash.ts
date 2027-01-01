import { clearPendingCleanRoute, PENDING_CLEAN_ROUTE_TTL_MS, UUID_PATTERN } from './clean-routes.ts';
import { parseFieldReminderLocation } from './field-reminder-location.ts';
import { workspaceRoute } from './workspace-selection.ts';
import { parseTaskManagementLocation } from './workspace-shell.ts';

const key = 'sokubuy.login-return-hash.v1';
type Session = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

// Keep only staff navigation targets in this tab. Never persist customer tokens or OAuth fragments.
function isStaffHash(hash: unknown): hash is string {
  return typeof hash === 'string' && Boolean(
    workspaceRoute(hash) || parseTaskManagementLocation(hash) || parseFieldReminderLocation(hash)
    || (hash.startsWith('#team-maps/') && UUID_PATTERN.test(hash.slice('#team-maps/'.length))),
  );
}

export function saveLoginHash(storage: Session, hash: string, now = Date.now()): boolean {
  if (!isStaffHash(hash)) return false;
  clearPendingCleanRoute(storage);
  storage.setItem(key, JSON.stringify({ hash, expiresAt: now + PENDING_CLEAN_ROUTE_TTL_MS }));
  return true;
}

export function consumeLoginHash(storage: Session, now = Date.now()): string | null {
  const raw = storage.getItem(key);
  if (!raw) return null;
  storage.removeItem(key);
  try {
    const saved = JSON.parse(raw);
    return Number.isFinite(saved?.expiresAt) && saved.expiresAt > now && isStaffHash(saved.hash) ? saved.hash : null;
  } catch {
    return null;
  }
}
