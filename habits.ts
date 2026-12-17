import AsyncStorage from '@react-native-async-storage/async-storage';

export type Habit = { id: string; name: string; completedDates: string[] };
type OperationBase = { id: string; habitId: string };
export type Operation = OperationBase & (
  | { kind: 'create' | 'rename'; name: string }
  | { kind: 'mark'; day: string; completed: boolean }
  | { kind: 'delete' }
);

const storageKey = 'habit-tracker:habits:v1';

export async function loadHabits(): Promise<Habit[]> {
  const stored = await AsyncStorage.getItem(storageKey);
  return stored === null ? [] : JSON.parse(stored);
}

export function saveHabits(habits: Habit[]): Promise<void> {
  return AsyncStorage.setItem(storageKey, JSON.stringify(habits));
}

export function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

export function applyOperation(habits: Habit[], operation: Operation): Habit[] {
  const { habitId, kind } = operation;
  if (kind === 'create') {
    if (habits.some(({ id }) => id === habitId)) return habits;
    return [...habits, { id: habitId, name: operation.name, completedDates: [] }];
  }
  if (kind === 'delete') return habits.filter(({ id }) => id !== habitId);
  return habits.map((habit) => {
    if (habit.id !== habitId) return habit;
    if (operation.kind === 'rename') return { ...habit, name: operation.name };
    if (operation.kind !== 'mark') return habit;
    const dates = new Set(habit.completedDates);
    if (operation.completed) dates.add(operation.day);
    else dates.delete(operation.day);
    return { ...habit, completedDates: [...dates] };
  });
}
