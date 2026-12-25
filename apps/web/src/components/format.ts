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
export const utc = (iso: string | null) => (iso ? `${iso.slice(0, 19).replace('T', ' ')} UTC` : 'Not yet');
export const num = (n: number | null) => (n === null ? 'n/a' : n.toLocaleString('en-US'));
export function duration(ms: number | null): string {
  if (ms === null) return 'n/a';
  if (ms < 1) return '<1 ms';
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}
export const metricText = (v: number | string | boolean | null) =>
  v === null ? 'n/a' : typeof v === 'number' ? num(v) : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : v;
