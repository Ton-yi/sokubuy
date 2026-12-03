export interface TeamCreateInput {
  teamName: string;
  displayName: string;
}

export interface TeamCreateAttempt {
  id: string;
  userId: string;
  input: TeamCreateInput;
}

interface AttemptStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const controls = /[\u0000-\u001f\u007f-\u009f]/u;

export function teamAttemptKey(projectRef: string, userId: string): string {
  if (!/^[a-z0-9]{20}$/.test(projectRef) || !uuid.test(userId)) {
    throw new Error('创建进度的账号范围无效。');
  }
  return `stallrun-team-attempt.v1:${projectRef}:${userId}`;
}

export function sameTeamCreateInput(left: TeamCreateInput, right: TeamCreateInput): boolean {
  return left.teamName === right.teamName && left.displayName === right.displayName;
}

function checkedTeamAttempt(value: unknown, userId: string): TeamCreateAttempt {
  if (!value || typeof value !== 'object') throw new Error('团队创建进度无法恢复。');
  const attempt = value as Partial<TeamCreateAttempt>;
  if (typeof attempt.id !== 'string' || !uuid.test(attempt.id) || attempt.userId !== userId || !attempt.input) {
    throw new Error('团队创建进度无法恢复。');
  }
  const teamName = typeof attempt.input.teamName === 'string' ? attempt.input.teamName.trim() : '';
  const displayName = typeof attempt.input.displayName === 'string' ? attempt.input.displayName.trim() : '';
  if (!teamName || teamName.length > 120 || controls.test(teamName)) {
    throw new Error('请填写 1–120 字的团队名称，不含控制字符。');
  }
  if (!displayName || displayName.length > 80 || controls.test(displayName)) {
    throw new Error('请填写 1–80 字的团队内显示名，不含控制字符。');
  }
  return { id: attempt.id, userId, input: { teamName, displayName } };
}

export function readTeamAttempt(storage: AttemptStorage, projectRef: string, userId: string): TeamCreateAttempt | null {
  const raw = storage.getItem(teamAttemptKey(projectRef, userId));
  if (raw === null) return null;
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    throw new Error('团队创建进度无法恢复。');
  }
  if (!saved || typeof saved !== 'object' || !('schemaVersion' in saved) || saved.schemaVersion !== 1 || !('attempt' in saved)) {
    throw new Error('团队创建进度无法恢复。');
  }
  return checkedTeamAttempt(saved.attempt, userId);
}

export function saveTeamAttempt(storage: AttemptStorage, projectRef: string, attempt: TeamCreateAttempt): void {
  const checked = checkedTeamAttempt(attempt, attempt.userId);
  storage.setItem(teamAttemptKey(projectRef, attempt.userId), JSON.stringify({ schemaVersion: 1, attempt: checked }));
}

export function clearTeamAttempt(storage: AttemptStorage, projectRef: string, attempt: TeamCreateAttempt): void {
  const current = readTeamAttempt(storage, projectRef, attempt.userId);
  if (current?.id === attempt.id) storage.removeItem(teamAttemptKey(projectRef, attempt.userId));
}
