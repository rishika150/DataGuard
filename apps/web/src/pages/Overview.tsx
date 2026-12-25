import type { DashboardDto } from '@dataguard/contracts';
import { Link } from 'react-router-dom';
import { useApi } from '../api/hooks';
import { label, num, utc } from '../components/format';
import { RunTable } from '../components/RunTable';
import { Badge, DemoTag, Empty, Load, PageHead, Panel, Table } from '../components/ui';

export function Overview() {
  const dashboard = useApi<DashboardDto>('/dashboard', () => 10_000);
  return (
    <>
      <PageHead title="Overview" />
      <Load from={dashboard}>
        {(d) => (
          <>
            <div className="split">
              <Panel title="Active incidents" aside={<Link to="/incidents">View all</Link>}>
                <p className="headline" data-testid="active-incidents">
                  {num(d.incidents.active)}
                </p>
                <p className="muted">
                  {num(d.incidents.open)} open, {num(d.incidents.acknowledged)} acknowledged
                </p>
                <ul className="inline">
                  {d.incidents.bySeverity.map((s) => (
                    <li key={s.severity}>
                      <Badge value={s.severity} /> {num(s.count)}
                    </li>
                  ))}
                </ul>
              </Panel>
              <Panel title="Run outcomes">
                {d.runOutcomes.length === 0 ? (
                  <Empty>No run has completed yet.</Empty>
                ) : (
                  <ul className="inline large">
                    {d.runOutcomes.map((o) => (
                      <li key={o.outcome}>
                        <Badge value={o.outcome} /> {num(o.count)}
                      </li>
                    ))}
                  </ul>
                )}
                <p className="muted">
                  Worker <Badge value={d.worker.status} /> {d.worker.lastSeenAt && `last seen ${utc(d.worker.lastSeenAt)}`}
                </p>
              </Panel>
              <Panel title="Source health" aside={<Link to="/sources">Details</Link>}>
                <ul className="stack">
                  {d.sources.map((s) => (
                    <li key={s.id}>
                      <Link to={`/sources/${s.id}`}>{s.displayName}</Link> <Badge value={s.verificationState} />
                    </li>
                  ))}
                </ul>
              </Panel>
            </div>
            <Panel title="Latest result per batch">
              {d.latestByBatch.length === 0 ? (
                <Empty>
                  No results yet. <Link to="/runs">Start a run</Link> to compare a batch.
                </Empty>
              ) : (
                <Table
                  caption="Latest result per batch"
                  head={['Batch', 'Outcome', 'Missing keys', 'Extra keys', 'Duplicate groups', 'Amount mismatches', 'Row delta', 'Completed']}
                >
                  {d.latestByBatch.map((b) => (
                    <tr key={b.runId}>
                      <td>
                        <Link to={`/runs/${b.runId}`}>{b.batchCode}</Link> <DemoTag show={b.demo} />
                      </td>
                      <td>
                        <Badge value={b.outcome} />
                      </td>
                      <td>{num(b.missing)}</td>
                      <td>{num(b.extra)}</td>
                      <td>{num(b.duplicateGroups)}</td>
                      <td>{num(b.amountMismatches)}</td>
                      <td>{num(b.countDelta)}</td>
                      <td>{utc(b.completedAt)}</td>
                    </tr>
                  ))}
                </Table>
              )}
            </Panel>
            <Panel title="Recent runs" aside={<Link to="/runs">View all</Link>}>
              {d.recentRuns.length === 0 ? <Empty>No runs yet.</Empty> : <RunTable runs={d.recentRuns} />}
            </Panel>
            <Panel title="Freshness">
              {d.freshness.length === 0 ? (
                <Empty>Freshness appears after the first completed run.</Empty>
              ) : (
                <Table caption="Freshness" head={['Batch', 'Source', 'Status', 'Finding', 'Measured as of']}>
                  {d.freshness.map((f) => (
                    <tr key={`${f.runId}-${f.scope}`}>
                      <td>{f.batchCode}</td>
                      <td>{label(f.scope)}</td>
                      <td>
                        <Badge value={f.status} />
                      </td>
                      <td>{f.summary}</td>
                      <td>{utc(f.asOf)}</td>
                    </tr>
                  ))}
                </Table>
              )}
            </Panel>
          </>
        )}
      </Load>
    </>
  );
}
