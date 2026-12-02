/**
 * Event dates are stored as plain calendar days ('yyyy-mm-dd', from
 * <input type="date">). `new Date('2026-12-05')` parses that as UTC midnight,
 * so in a UTC-negative zone (America/Mexico_City) it renders one day EARLIER
 * ("4 de diciembre"). These helpers always read the day as LOCAL midnight.
 *
 * Kept dependency-free (no imports) so tests can load it in a child process.
 */

const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/;

/** Parses 'yyyy-mm-dd' (optionally followed by a time) as a LOCAL date; null when invalid. */
export function parseEventDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const match = CALENDAR_DAY.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(2000, 0, 1, 0, 0, 0, 0);
  // setFullYear avoids the 0-99 → 1900+ quirk of the Date(y, m, d) constructor.
  date.setFullYear(year, month - 1, day);
  // Reject overflow such as 2026-02-31 (Date would roll it into March).
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}

/**
 * Long Spanish (Mexico) label, e.g. "5 de diciembre de 2026". Empty input → '';
 * an unparseable value is returned as typed (never shifted to another day).
 */
export function formatEventDateLong(value: string | null | undefined): string {
  if (!value || !value.trim()) return '';
  const date = parseEventDate(value);
  return date ? date.toLocaleDateString('es-MX', { dateStyle: 'long' }) : value.trim();
}
