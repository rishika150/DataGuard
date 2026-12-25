const ACRONYMS: Record<string, string> = { Postgres: 'PostgreSQL', Mongodb: 'MongoDB', Ai: 'AI' };

/** CHECK_KEY_COVERAGE to "Check key coverage", rowsWithoutKey to "Rows without key". */
export function label(code: string): string {
  const words = code
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .toLowerCase();
  const text = words.charAt(0).toUpperCase() + words.slice(1);
  return ACRONYMS[text] ?? text;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** All dates are UTC, taken from the ISO text so the viewer's time zone cannot shift them. */
export const day = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
export const clock = (iso: string) => iso.slice(11, 19);
export const shortTime = (iso: string) => `${day(iso).slice(0, -5)}, ${clock(iso)}`;
export const utc = (iso: string | null) => (iso ? `${day(iso)}, ${clock(iso)} UTC` : 'Not yet');
export const num = (n: number | null) => (n === null ? 'n/a' : n.toLocaleString('en-US'));
export function duration(ms: number | null): string {
  if (ms === null) return 'n/a';
  if (ms < 1) return '<1 ms';
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}
export const metricText = (v: number | string | boolean | null) =>
  v === null ? 'n/a' : typeof v === 'number' ? num(v) : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v;
