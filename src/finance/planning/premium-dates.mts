export type PremiumFrequency = 'monthly' | 'quarterly' | 'annual' | 'once';
export function premiumDates(start: string, end: string, frequency: PremiumFrequency) {
  const step = { once: 0, monthly: 1, quarterly: 3, annual: 12 }[frequency];
  const [year, month, day] = start.split('-').map(Number);
  const dates: string[] = [];
  for (let offset = 0; dates.length <= 1200; offset += step) {
    const last = new Date(Date.UTC(year, month + offset, 0)).getUTCDate();
    const due = new Date(Date.UTC(year, month - 1 + offset, Math.min(day, last)))
      .toISOString()
      .slice(0, 10);
    if (due > end) return dates;
    dates.push(due);
    if (!step) return dates;
  }
  throw Error('Payment term too long');
}
