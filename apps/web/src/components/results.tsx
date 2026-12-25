import type { CheckResultDto } from '@dataguard/contracts';
import { Link } from 'react-router-dom';
import { duration, label, metricText } from './format';
import { Badge } from './ui';

interface Mismatch {
  orderId: string;
  reference: number;
  downstream: number;
}
type Result = Omit<CheckResultDto, 'id' | 'runId' | 'createdAt'>;

/** All values render as text nodes, so source content can never become markup. */
export function EvidenceView({ result }: { result: Result }) {
  const { sampleIds, sampleTruncated, details } = result.evidence;
  const mismatches = (details.mismatches as Mismatch[] | undefined) ?? [];
  const rest = Object.fromEntries(Object.entries(details).filter(([k]) => k !== 'mismatches'));
  return (
    <div className="evidence">
      <dl className="metrics">
        {Object.entries(result.metrics).map(([k, v]) => (
          <div key={k}>
            <dt>{label(k)}</dt>
            <dd data-metric={k}>{metricText(v)}</dd>
          </div>
        ))}
      </dl>
      {mismatches.length > 0 ? (
        <div className="table-wrap" tabIndex={0} role="region" aria-label="Amount mismatches">
          <table>
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Reference (minor units)</th>
                <th scope="col">Downstream (minor units)</th>
              </tr>
            </thead>
            <tbody>
              {mismatches.map((m) => (
                <tr key={m.orderId}>
                  <td className="mono">{m.orderId}</td>
                  <td>{m.reference}</td>
                  <td>{m.downstream}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        sampleIds.length > 0 && (
          <>
            <h4>
              Affected records {sampleTruncated ? `(first ${sampleIds.length} shown)` : `(${sampleIds.length})`}
            </h4>
            <ul className="ids">
              {sampleIds.map((id, i) => (
                <li key={`${id}-${i}`}>{id}</li>
              ))}
            </ul>
          </>
        )
      )}
      {Object.keys(rest).length > 0 && (
        <details>
          <summary>Raw evidence</summary>
          <pre>{JSON.stringify(rest, null, 2)}</pre>
        </details>
      )}
    </div>
  );
}

export function ResultList({ results, incidents = {} }: { results: Result[]; incidents?: Record<string, string> }) {
  return (
    <ul className="results">
      {results.map((r) => {
        const incident = incidents[`${r.code}:${r.scope}`];
        return (
          <li key={`${r.code}:${r.scope}`} data-check={r.code} data-scope={r.scope}>
            <details open={r.status !== 'PASS'}>
              <summary>
                <Badge value={r.status} />
                <span className="result-name">
                  {label(r.code)} <span className="muted">{label(r.scope)}</span>
                </span>
                <span className="result-summary">{r.summary}</span>
                <span className="muted small">{duration(r.durationMs)}</span>
              </summary>
              <EvidenceView result={r} />
              <p className="muted small">
                Severity {label(r.severity)}, rule version {r.ruleVersion}
                {incident && (
                  <>
                    , <Link to={`/incidents/${incident}`}>open incident</Link>
                  </>
                )}
              </p>
            </details>
          </li>
        );
      })}
    </ul>
  );
}
