/**
 * "Remind me about this" — the presets, and the sentence that confirms one.
 *
 * Presets are computed from "now" rather than written down, and are pure so the
 * awkward cases (asking at 4 pm on Friday, asking at 2 am) can be pinned by a
 * test instead of discovered on a Monday. Times are the browser's local time:
 * that is where the person is looking at a clock.
 */

export interface ReminderPreset {
  id: 'in20' | 'in1h' | 'in3h' | 'tomorrow' | 'nextWeek';
  label: string;
  at: Date;
}

/** Nine in the morning: late enough to be a working time, early enough to be useful. */
const MORNING_HOUR = 9;

function minutesFrom(now: Date, minutes: number): Date {
  return new Date(now.getTime() + minutes * 60_000);
}

function morningOf(now: Date, daysAhead: number): Date {
  const at = new Date(now);
  at.setDate(at.getDate() + daysAhead);
  at.setHours(MORNING_HOUR, 0, 0, 0);
  return at;
}

/**
 * The five stock options.
 *
 * "Tomorrow" is always tomorrow morning, never "in 24 hours": asking at 11 pm
 * for tomorrow and being pinged at 11 pm tomorrow is the opposite of the
 * request. "Next week" is the coming Monday at nine, and on a Monday it means
 * seven days ahead rather than today.
 */
export function reminderPresets(now: Date): ReminderPreset[] {
  const daysToMonday = (8 - now.getDay()) % 7 || 7;
  return [
    { id: 'in20', label: 'In 20 minutes', at: minutesFrom(now, 20) },
    { id: 'in1h', label: 'In 1 hour', at: minutesFrom(now, 60) },
    { id: 'in3h', label: 'In 3 hours', at: minutesFrom(now, 180) },
    { id: 'tomorrow', label: 'Tomorrow', at: morningOf(now, 1) },
    { id: 'nextWeek', label: 'Next week', at: morningOf(now, daysToMonday) },
  ];
}

const DAY_MS = 86_400_000;

/** "3:30 PM", "tomorrow at 9:00 AM", "Mon, Sep 28 at 9:00 AM" — for the confirmation toast. */
export function describeReminder(at: Date, now: Date): string {
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.round((startOfDay(at).getTime() - startOfDay(now).getTime()) / DAY_MS);
  if (days <= 0) return time;
  if (days === 1) return `tomorrow at ${time}`;
  const date = at.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  return `${date} at ${time}`;
}

/** Value for `<input type="datetime-local">`, in local time (an ISO string would be UTC). */
export function toLocalInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
