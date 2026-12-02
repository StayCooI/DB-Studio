export function getLocalDateString(now: Date = new Date()): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function parseLocalDate(yyyyMmDd: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyyMmDd.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const d = new Date(year, month, day);
  if (
    Number.isNaN(d.getTime()) ||
    d.getFullYear() !== year ||
    d.getMonth() !== month ||
    d.getDate() !== day
  ) {
    return null;
  }
  return d;
}

export function daysUntilDate(targetDateStr: string, now: Date = new Date()): number | null {
  const target = parseLocalDate(targetDateStr);
  if (!target) return null;
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffMs = target.getTime() - todayMidnight.getTime();
  return Math.round(diffMs / 86_400_000);
}

export function formatCountdownLabel(days: number | null): string {
  if (days === null) return 'Chưa đặt ngày';
  if (days > 0) return `Còn ${days} ngày`;
  if (days === 0) return 'Thi hôm nay';
  return `Đã qua ${Math.abs(days)} ngày`;
}

export function formatVietnameseDate(yyyyMmDd: string): string {
  const date = parseLocalDate(yyyyMmDd);
  if (!date) return '—';
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}
