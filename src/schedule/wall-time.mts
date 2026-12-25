// Scheduling wall times accept Arabic digits and ordinary spoken Chinese
// numerals. This conversion is limited to the clock, so the user's research
// question (including relative windows such as the last 12 hours) is unchanged.
// The existing Daily Watch engine uses this one product timezone; no platform promise.
export const DAILY_WATCH_TIME_ZONE = 'Asia/Shanghai';
const clockDigits = '[0-9０-９零〇一二两三四五六七八九十]{1,3}';
const scheduleClock = new RegExp(
  '^(' +
    clockDigits +
    ')(?:(?:\\s*[:：]\\s*([0-5０-５][0-9０-９])\\s*(am|pm)?)|(?:\\s*(?:点|时)\\s*(?:(' +
    clockDigits +
    ')\\s*分|(半))?)|\\s*(am|pm))',
  'iu'
);
function clockNumber(raw: string) {
  const value = raw.normalize('NFKC');
  if (/^\d{1,2}$/u.test(value)) return Number(value);
  const digits: Record<string, number> = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9
  };
  if (Object.hasOwn(digits, value)) return digits[value];
  const tens = /^([一二三四五])?十([一二三四五六七八九])?$/u.exec(value);
  if (tens) return (tens[1] ? digits[tens[1]] : 1) * 10 + (tens[2] ? digits[tens[2]] : 0);
  const zero = /^[零〇]([一二三四五六七八九])$/u.exec(value);
  if (zero) return digits[zero[1]];
  return NaN;
}
function readScheduleClock(value: string, period?: string) {
  const clock = scheduleClock.exec(value);
  if (!clock) return;
  const [, h, minutes, suffix, cnMinutes, half, meridiem] = clock;
  const ampm = suffix || meridiem;
  let hour = clockNumber(h);
  const minute = minutes
    ? clockNumber(minutes)
    : cnMinutes
      ? clockNumber(cnMinutes)
      : half
        ? 30
        : 0;
  if (
    !Number.isInteger(hour) ||
    hour > 23 ||
    !Number.isInteger(minute) ||
    minute > 59 ||
    ((period || ampm) && (hour < 1 || hour > 12)) ||
    (period && ampm)
  )
    return;
  const rest = value.slice(clock[0].length);
  if (
    /^[:：]/u.test(rest.trimStart()) ||
    new RegExp('^' + clockDigits + '\\s*分', 'u').test(rest.trimStart())
  )
    return;
  if (period || ampm) hour = (hour % 12) + (/^(下午|晚上|中午|pm)$/i.test(period || ampm) ? 12 : 0);
  return {
    end: clock[0].length,
    localTime: String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0')
  };
}

// The input is a structured tool parameter, never the surrounding utterance.
export function parseScheduleWallTime(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const period = /^(上午|早上|下午|晚上|中午)\s*/u.exec(text);
  const clock = readScheduleClock(text.slice(period?.[0].length ?? 0), period?.[1]);
  return clock && !text.slice((period?.[0].length ?? 0) + clock.end).trim()
    ? clock.localTime
    : null;
}
