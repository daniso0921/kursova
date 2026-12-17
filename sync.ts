import type { Habit } from './habits';
import { applyOperation, type Operation } from './habits';
import { Platform } from 'react-native';

export type Session = { accountId: string; email: string; token: string };
export type Workspace = { habits: Habit[]; pending: Operation[]; cursor: number };
type Change = Habit & { deleted: boolean };
type SyncResult = { changes: Change[]; cursor: number; reset: boolean };

const base = process.env.EXPO_PUBLIC_API_URL?.replace(/\/$/, '') ??
  (Platform.OS === 'android' ? 'http://10.0.2.2:8000' : Platform.OS === 'web' ? '' : 'http://localhost:8000');

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function post<T>(path: string, data: object, token?: string): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(data),
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      let message = typeof body?.detail === 'string' ? body.detail : 'Сервер не прийняв запит.';
      if (response.status === 422 && Array.isArray(body?.detail)) {
        const fields = new Set(body.detail.flatMap((item: { loc?: unknown } | null) =>
          Array.isArray(item?.loc) ? item.loc : []));
        if (fields.has('email')) message = 'Введи коректну адресу електронної пошти.';
        else if (fields.has('password')) message = 'Пароль має містити від 8 до 128 символів і не може складатися лише з пробілів.';
        else message = 'Перевір формат даних. Сервер відхилив некоректні поля.';
      }
      throw new ApiError(response.status, message);
    }
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

export function authenticate(mode: 'login' | 'register', email: string, password: string) {
  return post<Session>(`/api/auth/${mode}`, { email, password });
}

export function revokeSession(session: Session) {
  return post<{ status: string }>('/api/auth/logout', {}, session.token);
}

export function sendChanges(session: Session, cursor: number, operations: Operation[]) {
  return post<SyncResult>('/api/sync', { cursor, operations }, session.token);
}

export function mergeChanges(workspace: Workspace, result: SyncResult, sent: Operation[]): Workspace {
  const acknowledged = new Set(sent.map(({ id }) => id));
  const pending = workspace.pending.filter(({ id }) => !acknowledged.has(id));
  // The reply may include remote edits to a habit changed locally while the request was in flight.
  const habits = new Map((result.reset ? [] : workspace.habits).map((habit) => [habit.id, habit]));
  const deleted = new Set<string>();
  for (const { deleted: removed, ...habit } of result.changes) {
    if (removed) {
      habits.delete(habit.id);
      deleted.add(habit.id);
    } else {
      habits.set(habit.id, habit);
    }
  }
  const merged = pending.filter(({ habitId }) => !deleted.has(habitId))
    .reduce(applyOperation, [...habits.values()]);
  return { habits: merged, pending, cursor: result.cursor };
}
