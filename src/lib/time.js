const DHAKA = 'Asia/Dhaka';

/** Today's date in Bangladesh time as YYYY-MM-DD, offset by a number of days. */
function dhakaDate(offsetDays = 0) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: DHAKA,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000));
  const part = (type) => parts.find((p) => p.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Turns "YYYY-MM-DD HH:mm" (or ISO-like with T / optional seconds, Bangladesh time) into a Date, or null when malformed. */
function parseDhakaDateTime(value) {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::\d{2})?$/.exec(String(value || '').trim());
  if (!match) return null;
  const date = new Date(`${match[1]}T${match[2]}:00+06:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Formats a Date or ISO timestamp in Bangladesh time (e.g. "06 Dec 2026, 10:00"). */
function formatDhakaDateTime(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: DHAKA,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

module.exports = { dhakaDate, parseDhakaDateTime, formatDhakaDateTime };
