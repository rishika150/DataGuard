type Fields = Record<string, string | number | boolean | null | undefined>;

const redact = (s: string) =>
  s.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[redacted-url]').replace(/(password|secret|token|api_key)=\S+/gi, '$1=[redacted]').replace(/\b(bearer\s+|sk-)[\w.-]+/gi, '$1[redacted]');

function write(level: string, msg: string, fields: Fields = {}) {
  const safe = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === 'string' ? redact(v) : v]));
  process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), level, msg: redact(msg), ...safe })}\n`);
}

/** Structured JSON logs. Pass ids and codes, never rows, bodies or DSNs. */
export const log = {
  info: (msg: string, fields?: Fields) => write('info', msg, fields),
  warn: (msg: string, fields?: Fields) => write('warn', msg, fields),
  error: (msg: string, fields?: Fields) => write('error', msg, fields),
};

/** Driver messages can echo values or hosts, so only the class and code are kept. */
export function errorTag(e: unknown): string {
  if (!(e instanceof Error)) return 'UnknownError';
  const { code } = e as { code?: string | number };
  return code === undefined ? e.name : `${e.name}:${code}`;
}
