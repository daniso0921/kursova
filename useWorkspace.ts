import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useRef, useState } from 'react';
import { applyOperation, loadHabits, saveHabits, type Operation } from './habits';
import { ApiError, mergeChanges, sendChanges, type Session, type Workspace } from './sync';

const empty: Workspace = { habits: [], pending: [], cursor: 0 };

export function useWorkspace(session: Session | null) {
  const key = session ? `habit-tracker:account:${session.accountId}` : null;
  const current = useRef<Workspace | null>(null);
  const writes = useRef(Promise.resolve());
  const mounted = useRef(false);
  const syncing = useRef(false);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState<'idle' | 'syncing' | 'offline' | 'failed' | 'expired'>('idle');

  useEffect(() => {
    let active = true;
    mounted.current = true;
    const read = key
      ? AsyncStorage.getItem(key).then((stored) => stored ? JSON.parse(stored) as Workspace : empty)
      : loadHabits().then((habits) => ({ ...empty, habits }));
    void read.then((value) => {
      if (active) {
        current.current = value;
        setWorkspace(value);
      }
    }).catch(() => {
      if (active) setError('Не вдалося відкрити локальне сховище.');
    });
    return () => {
      active = false;
      mounted.current = false;
    };
  }, [key]);

  const commit = useCallback((update: (previous: Workspace) => Workspace) => {
    const write = writes.current.then(async () => {
      if (!mounted.current || !current.current) throw new Error('Storage is unavailable');
      const next = update(current.current);
      if (key) await AsyncStorage.setItem(key, JSON.stringify(next));
      else await saveHabits(next.habits);
      current.current = next;
      if (mounted.current) setWorkspace(next);
    });
    writes.current = write.catch(() => {});
    return write;
  }, [key]);

  const synchronize = useCallback(async () => {
    if (!mounted.current || !session || !current.current || syncing.current) return;
    syncing.current = true;
    setStatus('syncing');
    try {
      let remaining = current.current.pending.length;
      // Send the queue that existed at the start. New edits remain available during the request.
      do {
        const snapshot = current.current;
        const batch = snapshot.pending.slice(0, Math.min(remaining, 100));
        const result = await sendChanges(session, snapshot.cursor, batch);
        if (!mounted.current) return;
        await commit((previous) => mergeChanges(previous, result, batch));
        remaining -= batch.length;
      } while (remaining > 0 && current.current.pending.length > 0);
      setStatus('idle');
    } catch (failure) {
      setStatus(failure instanceof ApiError
        ? failure.status === 401 ? 'expired' : 'failed'
        : 'offline');
    } finally {
      syncing.current = false;
    }
  }, [session, commit]);

  const ready = workspace !== null;
  useEffect(() => {
    if (!session || !ready) return;
    void synchronize();
    const timer = setInterval(synchronize, 4000);
    if (typeof window !== 'undefined') window.addEventListener?.('online', synchronize);
    return () => {
      clearInterval(timer);
      if (typeof window !== 'undefined') window.removeEventListener?.('online', synchronize);
    };
  }, [ready, session, synchronize]);

  async function record(operations: Operation[]): Promise<boolean> {
    setError('');
    try {
      await commit((previous) => ({
        ...previous,
        habits: operations.reduce(applyOperation, previous.habits),
        pending: session ? [...previous.pending, ...operations] : [],
      }));
      void synchronize();
      return true;
    } catch {
      setError('Не вдалося зберегти зміни. Спробуй ще раз.');
      return false;
    }
  }

  return { workspace, status, error, record, synchronize };
}
