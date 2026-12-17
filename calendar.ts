export function localDate(date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function shiftDate(date: string, days: number): string {
  const calendarDay = new Date(`${date}T12:00:00Z`);
  calendarDay.setUTCDate(calendarDay.getUTCDate() + days);
  return calendarDay.toISOString().slice(0, 10);
}

export function currentStreak(completedDates: string[], today: string): number {
  const completed = new Set(completedDates);
  let day = completed.has(today) ? today : shiftDate(today, -1);
  let count = 0;
  while (completed.has(day)) {
    count++;
    day = shiftDate(day, -1);
  }
  return count;
}
