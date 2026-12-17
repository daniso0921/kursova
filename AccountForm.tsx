import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { ApiError, authenticate, type Session } from './sync';

export default function AccountForm({ onSession, onCancel, initialEmail = '' }: {
  onSession: (session: Session) => Promise<void>;
  onCancel: () => void;
  initialEmail?: string;
}) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    if (busy) return;
    const address = email.trim();
    if (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setError('Введи коректну адресу електронної пошти.');
      return;
    }
    if (password.length < 8 || password.length > 128 || (mode === 'register' && !password.trim())) {
      setError('Пароль має містити від 8 до 128 символів і не може складатися лише з пробілів.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const session = await authenticate(mode, address, password);
      await onSession(session);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message :
        'Не вдалося завершити вхід. Перевір зв’язок із сервером і спробуй ще раз.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.title}>
        {mode === 'login' ? 'Вхід в акаунт' : 'Новий акаунт'}
      </Text>
      <Text style={styles.hint}>Один акаунт для синхронізації звичок на різних пристроях.</Text>
      <TextInput accessibilityLabel="Електронна пошта" placeholder="Електронна пошта"
        autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email"
        editable={!busy} value={email} onChangeText={setEmail} style={styles.input} />
      <TextInput accessibilityLabel="Пароль" placeholder="Пароль (від 8 символів)"
        secureTextEntry autoCapitalize="none" autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
        editable={!busy} value={password} onChangeText={setPassword} style={styles.input}
        onSubmitEditing={() => void submit()} />
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <Pressable accessibilityRole="button" disabled={busy}
        onPress={() => void submit()} style={styles.primary}>
        <Text style={styles.primaryText}>{busy ? 'Зачекай…' : mode === 'login' ? 'Увійти' : 'Створити акаунт'}</Text>
      </Pressable>
      <View style={styles.links}>
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => {
          setMode(mode === 'login' ? 'register' : 'login');
          setError('');
        }}>
          <Text style={styles.hint}>{mode === 'login' ? 'Зареєструватися' : 'Уже маю акаунт'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" disabled={busy} onPress={onCancel}>
          <Text style={styles.hint}>Закрити</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#ffffff', borderRadius: 20, padding: 20, gap: 12, borderWidth: 1, borderColor: '#e7ded8' },
  title: { fontSize: 24, fontWeight: '800', color: '#302044' },
  hint: { color: '#655969', fontSize: 14 },
  input: { borderWidth: 1, borderColor: '#c9bacf', borderRadius: 12, padding: 12, fontSize: 16, color: '#302044' },
  links: { flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, paddingVertical: 6 },
  primary: { backgroundColor: '#563d71', padding: 13, borderRadius: 12, alignItems: 'center' },
  primaryText: { color: '#ffffff', fontWeight: '700' },
  error: { color: '#8b241d' },
});
