const MONTHS = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
] as const;

export function todayLocalIso(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function yesterdayLocalIso(now: Date = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return todayLocalIso(d);
}

export function formatStampDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) {
    throw new Error(`Invalid date "${isoDate}". Expected YYYY-MM-DD.`);
  }
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);

  if (monthIndex < 0 || monthIndex > 11 || day < 1 || day > 31) {
    throw new Error(`Invalid calendar date "${isoDate}".`);
  }

  const probe = new Date(year, monthIndex, day);
  if (
    probe.getFullYear() !== year ||
    probe.getMonth() !== monthIndex ||
    probe.getDate() !== day
  ) {
    throw new Error(`Invalid calendar date "${isoDate}".`);
  }

  const dayStr = String(day).padStart(2, '0');
  return `${dayStr} ${MONTHS[monthIndex]} ${year}`;
}
