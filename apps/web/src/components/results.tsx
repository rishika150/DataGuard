import type { CheckResultDto } from '@dataguard/contracts';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { type EvidenceGroup, evidenceGroups, evidenceStatement } from '../lib/evidence';
import { duration, label, metricText } from './format';
import { Badge, Pager, Table } from './ui';

type Result = Omit<CheckResultDto, 'id' | 'runId' | 'createdAt'>;

const PAGE = 10;

/** A list of affected records. The filter covers only the records kept as evidence, and the text says so. */
function EvidenceRecords({ group }: { group: EvidenceGroup }) {
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(1);
  const wanted = filter.trim().toLowerCase();
  const matching = wanted ? group.rows.filter((r) => r[0]?.toLowerCase().includes(wanted)) : group.rows;
  const ids = group.columns.length === 1;
  const visible = ids ? matching : matching.slice((page - 1) * PAGE, page * PAGE);
  return (
    <section className="evidence-group" aria-label={group.title} data-evidence={group.key}>
      <h4>{group.title}</h4>
      <p className="muted" role="status">
        {evidenceStatement(group, { shown: visible.length, matching: matching.length, filtered: wanted !== '' })}
      </p>
      {group.rows.length > PAGE && (
        <label className="field">
          <span>Filter the {group.rows.length} listed records</span>
          <input
            type="search"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setPage(1);
            }}
          />
        </label>
      )}
      {ids ? (
        <ul className="ids">
          {visible.map(([id], i) => (
            <li key={`${id}-${i}`}>{id}</li>
          ))}
        </ul>
      ) : (
        visible.length > 0 && (
          <Table caption={`${group.title} records`} head={group.columns}>
            {visible.map((row, i) => (
              <tr key={`${row[0]}-${i}`}>
                {row.map((cell, c) => (
                  <td key={group.columns[c]} className={c === 0 ? 'mono' : undefined}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </Table>
        )
      )}
      {!ids && matching.length > PAGE && <Pager page={page} pageSize={PAGE} total={matching.length} onPage={setPage} />}
    </section>
  );
}

/** All values render as text nodes, so source content can never become markup. */
export function EvidenceView({ result }: { result: Result }) {
  const { details } = result.evidence;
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
      {evidenceGroups(result).map((g) => (
        <EvidenceRecords key={g.key} group={g} />
      ))}
      {Object.keys(details).length > 0 && (
        <details>
          <summary>Raw evidence</summary>
          <pre>{JSON.stringify(details, null, 2)}</pre>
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
