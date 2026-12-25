import { useState } from 'react';
import { Link } from 'react-router-dom';
import { type EvidenceGroup, evidenceGroups, evidenceStatement } from '../lib/evidence';
import { bySeriousness, checkName, findingText, findingTitle, type SideNames, summaryText } from '../lib/findings';
import { type Result, rowBalance } from '../lib/reconciliation';
import { duration, label, metricText } from './format';
import { RowBalanceView } from './RowBalance';
import { Badge, Pager, Table } from './ui';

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
      <div className="evidence-head">
        <div>
          <h4>{group.title}</h4>
          <p className="muted" role="status">
            {evidenceStatement(group, { shown: visible.length, matching: matching.length, filtered: wanted !== '' })}
          </p>
        </div>
        {group.rows.length > PAGE && (
          <label className="field">
            <span>Filter the {group.rows.length} listed records</span>
            <input
              type="search"
              placeholder="Order ID"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setPage(1);
              }}
            />
          </label>
        )}
      </div>
      {ids ? (
        <ul className="ids">
          {visible.map(([id], i) => (
            <li key={`${id}-${i}`}>{id}</li>
          ))}
        </ul>
      ) : (
        visible.length > 0 && (
          <Table caption={`${group.title} records`} head={group.columns} className={group.key === 'schema' ? '' : 'numeric'}>
            {visible.map((row, i) => (
              <tr key={`${row[0]}-${i}`}>
                {row.map((cell, c) => (
                  <td key={group.columns[c]} className={c === 0 ? 'id' : group.columns[c] === 'Difference' ? 'difference' : undefined}>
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
export function EvidenceView({ result, names }: { result: Result; names: SideNames }) {
  const { details } = result.evidence;
  if (Object.keys(result.metrics).length + Object.keys(details).length === 0) return null;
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
      {evidenceGroups(result, names).map((g) => (
        <EvidenceRecords key={g.key} group={g} />
      ))}
      {Object.keys(details).length > 0 && (
        <details className="raw">
          <summary>Raw evidence</summary>
          <pre>{JSON.stringify(details, null, 2)}</pre>
        </details>
      )}
    </div>
  );
}

interface Props {
  results: Result[];
  names: SideNames;
  incidents?: Record<string, string>;
  /** Set for a whole run, whose results can explain a row difference and are worth narrowing to one finding. */
  whole?: boolean;
}
const keyOf = (r: Result) => `${r.code}:${r.scope}`;

function ResultItem({ r, names, incident, all }: { r: Result; names: SideNames; incident?: string; all?: Result[] }) {
  const attention = r.status !== 'PASS';
  const title = findingTitle(r, names);
  const name = checkName(r, names);
  const balance = all && attention && r.code === 'ROW_COUNT' ? rowBalance(all) : null;
  const text = attention ? findingText(r, names) : null;
  return (
    <li data-check={r.code} data-scope={r.scope} className={attention ? 'finding' : undefined}>
      <details open={attention}>
        <summary>
          <Badge value={r.status} />
          <span className="result-name">{title}</span>
          {text === null && <span className="result-summary">{summaryText(r, names)}</span>}
        </summary>
        <div className="result-body">
          {text !== null && <p>{text}</p>}
          {balance && balance.kind !== 'unavailable' && (
            <div className="inset">
              <RowBalanceView balance={balance} names={names} />
            </div>
          )}
          <EvidenceView result={r} names={names} />
          <p className="muted small">
            {name}, {attention ? `${label(r.severity).toLowerCase()} severity, ` : ''}rule version {r.ruleVersion}, evaluated in {duration(r.durationMs)}
            {incident && (
              <>
                , <Link to={`/incidents/${incident}`}>open incident</Link>
              </>
            )}
          </p>
        </div>
      </details>
    </li>
  );
}

/** Whatever needs attention comes first and is open. Passed checks follow in one group. */
export function ResultList({ results, names, incidents = {}, whole = false }: Props) {
  const [only, setOnly] = useState<string | null>(null);
  const attention = bySeriousness(results.filter((r) => r.status !== 'PASS'));
  const passed = results.filter((r) => r.status === 'PASS');
  const shown = attention.filter((r) => only === null || keyOf(r) === only);
  const item = (r: Result) => <ResultItem key={keyOf(r)} r={r} names={names} incident={incidents[keyOf(r)]} all={whole ? results : undefined} />;
  return (
    <>
      {whole && attention.length > 1 && (
        <div className="tabs" role="group" aria-label="Show findings">
          <button type="button" aria-pressed={only === null} onClick={() => setOnly(null)}>
            All findings
          </button>
          {attention.map((r) => (
            <button key={keyOf(r)} type="button" aria-pressed={only === keyOf(r)} onClick={() => setOnly(keyOf(r))}>
              {findingTitle(r, names)}
            </button>
          ))}
        </div>
      )}
      {shown.length > 0 && <ul className="results">{shown.map(item)}</ul>}
      {passed.length > 0 && (
        <details className="disclosure" open={attention.length === 0}>
          <summary>
            {passed.length} passed {passed.length === 1 ? 'check' : 'checks'}
          </summary>
          <ul className="results">{passed.map(item)}</ul>
        </details>
      )}
    </>
  );
}
