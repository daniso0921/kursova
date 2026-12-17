import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { loadHabits, newId, saveHabits, type Operation } from './habits';
import { currentStreak, localDate, shiftDate } from './calendar';
import AccountForm from './AccountForm';
import { revokeSession, type Session } from './sync';
import { useWorkspace } from './useWorkspace';

const sessionKey = 'habit-tracker:session';
const easeOut = Easing.bezier(0.23, 1, 0.32, 1);
const weekday = new Intl.DateTimeFormat('uk-UA', { weekday: 'short', timeZone: 'UTC' });
const fullDate = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', timeZone: 'UTC' });

function calendarDate(day: string) {
  return new Date(`${day}T12:00:00Z`);
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (active) setReduced(value);
    }).catch(() => {});
    const change = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => { active = false; change?.remove(); };
  }, []);
  return reduced;
}

function Checkmark({ done, reduced }: { done: boolean; reduced: boolean }) {
  const scale = useRef(new Animated.Value(done ? 1 : 0.8)).current;
  useEffect(() => {
    if (!done || reduced) {
      scale.setValue(done ? 1 : 0.8);
      return;
    }
    const animation = Animated.timing(scale, { toValue: 1, duration: 240, easing: easeOut, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [done, reduced, scale]);
  return (
    <View style={[styles.checkbox, done && styles.checked]}>
      {done && <Animated.Text style={[styles.addText, { transform: [{ scale }] }]}>✓</Animated.Text>}
    </View>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [accountOpen, setAccountOpen] = useState(false);
  const [sessionError, setSessionError] = useState('');

  useEffect(() => {
    void AsyncStorage.getItem(sessionKey).then((stored) => {
      setSession(stored ? JSON.parse(stored) as Session : null);
    }).catch(() => {
      setSessionError('Не вдалося прочитати збережений сеанс.');
      setSession(null);
    });
  }, []);

  async function changeSession(next: Session | null) {
    const previous = session;
    if (next) await AsyncStorage.setItem(sessionKey, JSON.stringify(next));
    else await AsyncStorage.removeItem(sessionKey);
    setSession(next);
    setSessionError('');
    setAccountOpen(false);
    if (!next && previous) void revokeSession(previous).catch(() => {});
  }

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.screen}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <View style={styles.content}>
            <View style={styles.topBar}>
              <View style={styles.brand}>
                <View style={styles.brandIcon} accessible={false}><Text style={styles.brandGlyph}>✦</Text></View>
                <Text style={styles.label}>Звички</Text>
              </View>
              {session !== undefined && (
                <Pressable accessibilityRole="button" style={styles.accountButton} onPress={() => {
                  if (!session) setAccountOpen(true);
                  else void changeSession(null).catch(() => setSessionError('Не вдалося вийти з акаунта.'));
                }}>
                  <Text style={styles.actionText}>{session ? 'Вийти' : 'Увійти'}</Text>
                </Pressable>
              )}
            </View>
            {sessionError ? <Text accessibilityRole="alert" style={styles.error}>{sessionError}</Text> : null}
            {accountOpen && <AccountForm initialEmail={session?.email} onSession={changeSession}
              onCancel={() => setAccountOpen(false)} />}
            {session === undefined ? <Text style={styles.muted}>Завантаження…</Text> :
              <HabitTracker key={session?.token ?? 'guest'} session={session}
                openAccount={() => setAccountOpen(true)} />}
          </View>
        </ScrollView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function HabitTracker({ session, openAccount }: { session: Session | null; openAccount: () => void }) {
  const { workspace, status, error, record, synchronize } = useWorkspace(session);
  const habits = workspace?.habits ?? null;
  const [name, setName] = useState('');
  const [today, setToday] = useState(localDate);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [guestCount, setGuestCount] = useState(0);
  const [importError, setImportError] = useState('');
  const [confirmImport, setConfirmImport] = useState(false);
  const savingRef = useRef(false);
  const progress = useRef(new Animated.Value(0)).current;
  const reduced = useReducedMotion();

  useEffect(() => {
    const timer = setInterval(() => setToday(localDate()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (session) void loadHabits().then((guestHabits) => setGuestCount(guestHabits.length)).catch(() => {});
  }, [session]);

  async function persist(operations: Operation[]): Promise<boolean> {
    if (savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    try {
      return await record(operations);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function resetForm() {
    setName('');
    setEditingId(null);
  }

  async function submitHabit() {
    const title = name.trim();
    if (!title || !habits) return;
    const operation: Operation = editingId
      ? { id: newId(), habitId: editingId, kind: 'rename', name: title }
      : { id: newId(), habitId: newId(), kind: 'create', name: title };
    if (await persist([operation])) resetForm();
  }

  function toggleHabit(id: string, completed: boolean) {
    const dayToToggle = selectedDay === null ? localDate() : date;
    const wasCompleted = dayToToggle === date ? completed :
      (habits?.find((habit) => habit.id === id)?.completedDates.includes(dayToToggle) ?? false);
    void persist([{ id: newId(), habitId: id, kind: 'mark', day: dayToToggle, completed: !wasCompleted }]);
  }

  async function deleteHabit(id: string) {
    if (!habits || !await persist([{ id: newId(), habitId: id, kind: 'delete' }])) return;
    if (editingId === id) resetForm();
    setDeletingId(null);
  }

  async function importGuestHabits() {
    setImportError('');
    const guestHabits = await loadHabits().catch(() => null);
    if (!guestHabits) {
      setImportError('Не вдалося прочитати локальні звички.');
      return;
    }
    const operations = guestHabits.flatMap(({ id, name, completedDates }): Operation[] => [
      { id: `import-create-${id}`, habitId: id, kind: 'create', name },
      ...completedDates.map((day): Operation => ({
        id: `import-mark-${id}-${day}`, habitId: id, kind: 'mark', day, completed: true,
      })),
    ]);
    if (!await persist(operations)) return;
    try {
      await saveHabits([]);
      setGuestCount(0);
      setConfirmImport(false);
    } catch {
      setImportError('Звички додано в акаунт, але локальну копію не вдалося очистити.');
    }
  }

  const days = Array.from({ length: 7 }, (_, index) => shiftDate(today, index - 6));
  const date = selectedDay && days.includes(selectedDay) ? selectedDay : today;
  const completed = habits?.filter((habit) => habit.completedDates.includes(date)).length ?? 0;
  const total = habits?.length ?? 0;
  const percent = total ? Math.round(completed / total * 100) : 0;
  useEffect(() => {
    if (reduced) {
      progress.setValue(percent);
      return;
    }
    const animation = Animated.timing(progress, { toValue: percent, duration: 420, easing: easeOut, useNativeDriver: false });
    animation.start();
    return () => animation.stop();
  }, [percent, progress, reduced]);
  const canSubmit = habits !== null && !saving && name.trim().length > 0;
  const pendingCount = workspace?.pending.length ?? 0;
  const syncLabel = status === 'expired' ? 'Потрібен повторний вхід' :
    status === 'syncing' ? 'Синхронізація…' :
    status === 'offline' ? 'Немає зв’язку із сервером' :
    status === 'failed' ? 'Помилка синхронізації' :
    pendingCount ? 'Очікує синхронізації' : workspace ? 'Синхронізовано' : 'Завантаження…';

  return (
    <>
            <View style={styles.hero}>
              <View pointerEvents="none" style={styles.heroArt}>
                <View style={styles.orbitOuter} />
                <View style={styles.orbitInner} />
                <View style={styles.orbitDot} />
              </View>
              <Text style={styles.heroCaption}>{fullDate.format(calendarDate(date))}</Text>
              <Text accessibilityRole="header" style={styles.heading}>{date === today ? 'Сьогодні' : 'Історія'}</Text>
              <View style={styles.progressHeader}>
                <Text style={styles.heroCaption}>{total > 0 && completed === total ? 'Усі звички виконано' : `Виконано ${completed} з ${total}`}</Text>
                <Text style={styles.progressPercent}>{percent}%</Text>
              </View>
              <View accessibilityRole="progressbar" accessibilityLabel="Прогрес за день"
                accessibilityValue={{ min: 0, max: 100, now: percent }} style={styles.progressTrack}>
                <Animated.View style={[styles.progressFill, {
                  width: progress.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }),
                }]} />
              </View>
            </View>
            <View style={styles.syncPanel}>
              <View style={[styles.statusDot, session && status === 'offline' && styles.offlineDot]} />
              <View style={styles.habitDetails}>
                <Text style={styles.actionText}>{session ? syncLabel : 'Локальний режим'}</Text>
                <Text style={styles.muted}>
                  {session ? `${session.email}${pendingCount ? ` · Змін у черзі: ${pendingCount}` : ''}` :
                    'Увійди, щоб синхронізувати звички між пристроями.'}
                </Text>
              </View>
              {session && (
                <Pressable accessibilityRole="button" disabled={status === 'syncing' || !workspace}
                  style={styles.accountButton} onPress={status === 'expired' ? openAccount : () => void synchronize()}>
                  <Text style={styles.actionText}>{status === 'expired' ? 'Увійти' : 'Синхронізувати'}</Text>
                </Pressable>
              )}
            </View>
            {session && guestCount > 0 && workspace && (
              confirmImport ? (
                <View style={styles.syncPanel}>
                  <Text style={styles.muted}>Звички буде перенесено в цей акаунт і прибрано з гостьового списку.</Text>
                  <Pressable accessibilityRole="button" disabled={saving}
                    style={styles.accountButton} onPress={() => void importGuestHabits()}>
                    <Text style={styles.actionText}>Перенести звички</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" disabled={saving}
                    style={styles.accountButton} onPress={() => setConfirmImport(false)}>
                    <Text style={styles.actionText}>Скасувати</Text>
                  </Pressable>
                </View>
              ) : (
                <Pressable accessibilityRole="button" disabled={saving}
                  style={styles.accountButton} onPress={() => setConfirmImport(true)}>
                  <Text style={styles.actionText}>Додати локальні звички в акаунт</Text>
                </Pressable>
              )
            )}
            <View style={styles.week}>
              {days.map((day) => (
                <Pressable key={day} accessibilityRole="button" accessibilityLabel={day}
                  accessibilityState={{ selected: day === date }}
                  onPress={() => setSelectedDay(day === today ? null : day)}
                  style={[styles.day, day === date && styles.selectedDay]}>
                  <Text style={[styles.dayWeekday, day === date && styles.addText]}>{weekday.format(calendarDate(day))}</Text>
                  <Text style={day === date ? styles.addText : styles.dayNumber}>{day.slice(8)}</Text>
                </Pressable>
              ))}
            </View>

            <Text accessibilityRole="header" style={styles.sectionTitle}>Мої звички</Text>
            <View style={styles.form}>
              <TextInput
                accessibilityLabel="Назва звички"
                editable={habits !== null && !saving}
                maxLength={80}
                onChangeText={setName}
                onSubmitEditing={() => void submitHabit()}
                placeholder="Наприклад, читати 10 хвилин"
                placeholderTextColor="#655969"
                returnKeyType="done"
                style={styles.input}
                value={name}
              />
              <Pressable accessibilityRole="button" disabled={!canSubmit}
                onPress={() => void submitHabit()} style={[styles.add, !canSubmit && styles.disabled]}>
                <Text style={styles.addText}>{editingId ? 'Зберегти' : 'Додати'}</Text>
              </Pressable>
            </View>
            {editingId ? (
              <Pressable accessibilityRole="button" disabled={saving} onPress={resetForm} style={styles.action}>
                <Text style={styles.muted}>Скасувати редагування</Text>
              </Pressable>
            ) : null}

            {error || importError ? <Text accessibilityRole="alert" style={styles.error}>{error || importError}</Text> : null}
            {!habits && !error ? <Text style={styles.muted}>Завантаження…</Text> : null}
            {habits?.length === 0 ? (
              <View style={styles.empty}><Text style={styles.muted}>Додай першу звичку, яку хочеш відстежувати.</Text></View>
            ) : null}
            {habits?.map((habit) => {
              const done = habit.completedDates.includes(date);
              return (
                <View key={habit.id} style={[styles.habit, done && styles.completed]}>
                  <Pressable accessibilityRole="checkbox" aria-checked={done}
                    accessibilityLabel={habit.name} accessibilityState={{ checked: done, disabled: saving }}
                    disabled={saving} onPress={() => toggleHabit(habit.id, done)} style={styles.habitRow}>
                    <Checkmark done={done} reduced={reduced} />
                    <View style={styles.habitDetails}>
                      <Text style={styles.habitName}>{habit.name}</Text>
                      <Text style={styles.muted}>Поточна серія · {currentStreak(habit.completedDates, today)}</Text>
                    </View>
                  </Pressable>
                  <View style={styles.actions}>
                    {deletingId === habit.id ? (
                      <>
                        <Pressable accessibilityRole="button" disabled={saving}
                          onPress={() => void deleteHabit(habit.id)} style={styles.action}>
                          <Text style={styles.error}>Підтвердити видалення</Text>
                        </Pressable>
                        <Pressable accessibilityRole="button" disabled={saving}
                          onPress={() => setDeletingId(null)} style={styles.action}>
                          <Text style={styles.muted}>Скасувати</Text>
                        </Pressable>
                      </>
                    ) : (
                      <>
                        <Pressable accessibilityRole="button" disabled={saving}
                          onPress={() => { setEditingId(habit.id); setName(habit.name); }} style={styles.action}>
                          <Text style={styles.muted}>Редагувати</Text>
                        </Pressable>
                        <Pressable accessibilityRole="button" disabled={saving}
                          onPress={() => setDeletingId(habit.id)} style={styles.action}>
                          <Text style={styles.error}>Видалити</Text>
                        </Pressable>
                      </>
                    )}
                  </View>
                </View>
              );
            })}
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f7f3ed' },
  scroll: { paddingHorizontal: 18, paddingTop: 26, paddingBottom: 48 },
  content: { width: '100%', maxWidth: 610, alignSelf: 'center', gap: 12 },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  brandIcon: { width: 38, height: 38, borderRadius: 13, backgroundColor: '#f3ce7c',
    alignItems: 'center', justifyContent: 'center' },
  brandGlyph: { fontSize: 22, color: '#35264c', includeFontPadding: false },
  label: { color: '#2f223e', fontSize: 22, fontWeight: '800', letterSpacing: -0.7 },
  hero: { backgroundColor: '#302044', borderRadius: 26, padding: 22, gap: 8, overflow: 'hidden' },
  heroArt: { position: 'absolute', width: 172, height: 172, right: -57, top: -55 },
  orbitOuter: { position: 'absolute', width: 172, height: 172, borderRadius: 86, borderWidth: 1, borderColor: '#77628e' },
  orbitInner: { position: 'absolute', width: 122, height: 122, left: 25, top: 25, borderRadius: 61, backgroundColor: '#4b3464' },
  orbitDot: { position: 'absolute', width: 15, height: 15, left: 47, bottom: 6, borderRadius: 8, backgroundColor: '#f3ce7c' },
  heading: { color: '#fff9f0', fontSize: 46, fontWeight: '800', letterSpacing: -2 },
  heroCaption: { color: '#e0d5ea', fontSize: 15, fontWeight: '500' },
  progressHeader: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginTop: 12, gap: 8 },
  progressPercent: { color: '#f8d582', fontSize: 20, fontWeight: '800' },
  progressTrack: { height: 9, backgroundColor: '#604a75', borderRadius: 10, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: '#f8d582', borderRadius: 10 },
  syncPanel: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 9, borderRadius: 17,
    backgroundColor: '#fffdfa', padding: 12, borderWidth: 1, borderColor: '#e7ded8' },
  statusDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#597c68' },
  offlineDot: { backgroundColor: '#ab5d26' },
  accountButton: { alignSelf: 'flex-start', minHeight: 42, paddingHorizontal: 12, paddingVertical: 8,
    backgroundColor: '#eee6f4', borderRadius: 12, justifyContent: 'center' },
  actionText: { color: '#493360', fontWeight: '700', fontSize: 14 },
  muted: { color: '#655969', fontSize: 14 },
  sectionTitle: { color: '#312440', fontSize: 24, letterSpacing: -0.5, fontWeight: '800', marginTop: 8 },
  form: { flexDirection: 'row', gap: 8 },
  input: { flex: 1, minWidth: 0, borderWidth: 1, borderColor: '#c9bacf', minHeight: 49,
    borderRadius: 14, padding: 12, backgroundColor: '#fffdfa', color: '#302044', fontSize: 16 },
  add: { backgroundColor: '#563d71', borderRadius: 14, paddingHorizontal: 16, justifyContent: 'center' },
  disabled: { backgroundColor: '#796985' },
  addText: { color: '#ffffff', fontWeight: '700' },
  week: { flexDirection: 'row', gap: 5 },
  day: { flex: 1, minHeight: 57, alignItems: 'center', justifyContent: 'center', gap: 3,
    borderRadius: 13, backgroundColor: '#fffdfa' },
  dayWeekday: { color: '#655969', fontSize: 11 },
  dayNumber: { color: '#38284a', fontSize: 15, fontWeight: '700' },
  selectedDay: { backgroundColor: '#563d71' },
  habit: { paddingHorizontal: 15, paddingTop: 11, paddingBottom: 2,
    borderRadius: 17, borderWidth: 1, borderColor: '#e7ded8', backgroundColor: '#fffdfa' },
  habitRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
  habitDetails: { flex: 1, minWidth: 0, gap: 3 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, paddingLeft: 42 },
  action: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  completed: { backgroundColor: '#eee7f5', borderColor: '#d8c8e7' },
  checkbox: { width: 30, height: 30, borderRadius: 10, borderWidth: 1,
    borderColor: '#937da5', alignItems: 'center', justifyContent: 'center' },
  checked: { backgroundColor: '#563d71', borderColor: '#563d71' },
  habitName: { color: '#302044', fontWeight: '700', fontSize: 17 },
  empty: { backgroundColor: '#fffdfa', padding: 16, borderRadius: 15, borderWidth: 1, borderColor: '#e7ded8' },
  error: { color: '#8b241d', fontSize: 14 },
});
