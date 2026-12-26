// Turns gate output into diagnostics that are safe to publish in a CI log.

/** Failed tests of a Jest JSON report: names, failure kinds and source locations, never assertion values. */
export function jestFailures(report) {
  const line = (text) => text.replace(/\s+/g, ' ').slice(0, 240);
  return report.testResults.filter((s) => s.status === 'failed').flatMap((suite) => {
    const file = suite.name.split(/[\\/]/).pop();
    const failed = suite.assertionResults.filter((t) => t.status === 'failed');
    // A suite that could not start has no test results.
    if (failed.length === 0) return [{ file, test: null, kind: 'suite did not run', at: file }];
    return failed.map((t) => {
      const message = t.failureMessages.join('\n');
      const kind = /Exceeded timeout/.test(message) ? 'Jest timeout' : /expect\(/.test(message) ? 'assertion' : 'error';
      const at = message.match(/tests\/(?:unit|integration|support)\/[\w.-]+\.ts:\d+/)?.[0] ?? file;
      return { file, test: line(t.fullName), kind, at };
    });
  });
}

/** Application log lines are dropped, except that warnings and errors keep their fixed message and error tag. */
function logLine(text) {
  const start = text.indexOf('{"ts":');
  if (start < 0) return text;
  try {
    const { level, msg, error } = JSON.parse(text.slice(start));
    return ['warn', 'error'].includes(level) ? `[${level}] ${msg}${error ? ` (${error})` : ''}` : null;
  } catch {
    return null;
  }
}

const redact = (text) =>
  text
    .replace(/(\w+:\/\/)[^\s/@]+@/g, '$1[redacted]@')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[redacted]')
    .replace(/\b(Bearer\s+|sk-)[\w.-]+/g, '$1[redacted]')
    .replace(/([\w-]*(?:password|secret|token|api_?key|cookie|session|authorization)[\w-]*["']?\s*[:=]\s*)(["']?)[^\s"',;]+\2/gi, '$1[redacted]');

/** The last lines of a gate's output without application logs or credentials. */
export function safeTail(output, lines = 60) {
  return output.split('\n').map(logLine).filter((l) => l !== null).slice(-lines).map(redact).join('\n');
}
