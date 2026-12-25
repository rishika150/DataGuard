import type { DashboardDto, IncidentDto, Page, RunDetailDto, RunDto } from '@dataguard/contracts';
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../api/hooks';
import { useSession } from '../auth/session';
import { DatabaseArt } from '../components/DatabaseArt';
import { clock, day, label, num, shortTime, utc } from '../components/format';
import { Icon } from '../components/icons';
import { RowBalanceView } from '../components/RowBalance';
import { RunTable } from '../components/RunTable';
import { Badge, DemoTag, Empty, ErrorNote, IncidentRow, Load, MoreLink, PageHead, Panel, Skeleton, Stats, Table } from '../components/ui';
import { type Banner, bannerFor, bySeriousness, findingLine, findingTitle } from '../lib/findings';
import { affectedOrders, amountAgreement, keyCoverage, percent, type Ratio, rowBalance } from '../lib/reconciliation';
import { type Side, useWorkspace } from '../workspace';

const SHOWN_INCIDENTS = 4;

function Hero({ banner, dataset, run }: { banner: Banner; dataset: string; run: RunDto | null }) {
  return (
    <section className={`hero ${banner.tone}`} aria-label="Latest run" data-testid="banner">
      <DatabaseArt />
      <p className="over">
        <i className="flag" />
        {dataset} <span aria-hidden="true">/</span> {run ? 'Latest run' : 'No runs'}
      </p>
      <h2>
        <b>{banner.strong}</b> {banner.rest}
      </h2>
      <p>{banner.text}</p>
      <Link className="btn" to={run ? `/runs/${run.id}` : '/runs'}>
        {banner.action} <Icon name="arrow" />
      </Link>
    </section>
  );
}

const ratioText = (r: Ratio | null) => (r ? percent(r) : 'n/a');

function figures(d: DashboardDto, run: RunDetailDto | null) {
  const enabled = d.sources.filter((s) => s.enabled);
  const reached = enabled.filter((s) => s.verificationState === 'HEALTHY').length;
  const coverage = run && keyCoverage(run.results);
  const agreement = run && amountAgreement(run.results);
  const none = run ? 'Not established in this run' : 'No completed run';
  return [
    {
      icon: 'alert' as const, label: 'Active incidents', value: num(d.incidents.active), testId: 'active-incidents',
      note: d.incidents.bySeverity.map((s) => `${num(s.count)} ${label(s.severity).toLowerCase()}`).join(' · ') || 'None open or acknowledged',
    },
    {
      icon: 'overview' as const, label: 'Key coverage', value: ratioText(coverage), testId: 'key-coverage',
      note: coverage ? `${num(coverage.part)} of ${num(coverage.whole)} IDs` : none,
    },
    {
      icon: 'runs' as const, label: 'Amount agreement', value: ratioText(agreement), testId: 'amount-agreement',
      note: agreement ? `${num(agreement.part)} of ${num(agreement.whole)} compared` : none,
    },
    {
      icon: 'database' as const, label: 'Sources reached', value: `${reached} / ${enabled.length}`, testId: 'sources-reached',
      note: enabled.map((s) => label(s.kind)).join(' · '),
    },
  ];
}

/** Incidents of the displayed run are described by their findings, others by their recorded title. */
function IncidentList({ incidents, run, side }: { incidents: IncidentDto[]; run: RunDetailDto | null; side: Side }) {
  const resultOf = (i: IncidentDto) => (i.runId === run?.id ? run.results.find((r) => r.id === i.checkResultId) : undefined);
  const newest = [...new Set(incidents.map((i) => i.runId))];
  const sorted = newest.flatMap((runId) => bySeriousness(incidents.filter((i) => i.runId === runId).map((i) => ({ i, status: 'FAIL' as const, severity: i.severity, code: i.checkCode }))));
  return (
    <ul className="rows">
      {sorted.slice(0, SHOWN_INCIDENTS).map(({ i }) => {
        const result = resultOf(i);
        return (
          <IncidentRow
            key={i.id}
            to={`/incidents/${i.id}`}
            severity={i.severity}
            title={result ? findingTitle(result, side) : i.title}
            detail={result ? findingLine(result, side) : `${i.batchCode}, opened ${shortTime(i.createdAt)} UTC`}
          />
        );
      })}
    </ul>
  );
}

function Dashboard({ d }: { d: DashboardDto }) {
  const { can } = useSession();
  const { sides, datasetName } = useWorkspace();
  const latest = d.recentRuns[0] ?? null;
  const completed = d.recentRuns.find((r) => r.state === 'COMPLETED') ?? null;
  const detail = useApi<RunDetailDto>(completed && `/runs/${completed.id}`);
  const open = useApi<Page<IncidentDto>>('/incidents?status=OPEN&pageSize=20', () => 10_000);
  const run = detail.data;
  const side = sides((run ?? latest)?.datasetId ?? '');
  const isLatest = completed !== null && completed.id === latest?.id;
  const waiting = isLatest && !run;
  const orders = run && affectedOrders(run.results);
  const previous = completed && !isLatest ? `From the previous completed run, ${completed.batchCode}` : null;
  return (
    <>
      <PageHead title="Overview">
        <DemoTag show={latest?.demo ?? false}>Synthetic demo</DemoTag>
        {latest && day(latest.completedAt ?? latest.createdAt)}
      </PageHead>
      {detail.error && <ErrorNote error={detail.error} retry={detail.reload} />}
      {waiting ? (
        !detail.error && <Skeleton />
      ) : (
        <Hero banner={bannerFor(latest, isLatest && run ? run.results : [], side, can('OPERATOR'))} dataset={latest ? datasetName(latest.datasetId, latest.datasetCode) : 'Reconciliation'} run={latest} />
      )}
      {previous && <p className="previous">{previous}. Coverage, agreement and row figures below do not describe the latest run.</p>}
      <Stats title="Key figures" items={figures(d, run)} />
      <div className="grid">
        <Panel title="Row reconciliation" aside={<span className="small muted">{run ? run.batchCode : 'Rows vs. reference'}</span>}>
          {run ? <RowBalanceView balance={rowBalance(run.results)} names={side} /> : detail.loading ? <Skeleton /> : <Empty>Rows are compared once a run completes.</Empty>}
        </Panel>
        <Panel title="Open incidents" aside={<MoreLink to="/incidents">View all</MoreLink>}>
          <Load from={open}>
            {(page) => (page.items.length ? <IncidentList incidents={page.items} run={run} side={side} /> : <Empty>{d.incidents.acknowledged ? 'Every active incident has been acknowledged.' : 'No incident is open.'}</Empty>)}
          </Load>
        </Panel>
      </div>
      <Panel title="Recent runs" aside={<MoreLink to="/runs">View all</MoreLink>}>
        {d.recentRuns.length ? <RunTable runs={d.recentRuns.slice(0, 5)} /> : <Empty>No run has been requested.</Empty>}
      </Panel>
      {d.latestByBatch.length > 0 && <BatchDetails d={d} side={side} />}
      {completed?.completedAt && (
        <p className="footnote">
          Latest completed run · {clock(completed.completedAt)} UTC.{orders ? ` ${num(orders)} distinct orders are affected, each counted once.` : ''}
        </p>
      )}
    </>
  );
}

function BatchDetails({ d, side }: { d: DashboardDto; side: Side }) {
  return (
    <section className="panel" aria-label="Batch details">
      <details className="disclosure">
        <summary>Latest result per batch</summary>
        <Table caption="Latest result per batch" className="numeric" head={['Batch', 'Outcome', 'Missing', 'Unexpected', 'Duplicate groups', 'Amount mismatches', 'Row difference', 'Completed · UTC']}>
          {d.latestByBatch.map((b) => (
            <tr key={b.runId}>
              <td>
                <Link to={`/runs/${b.runId}`}>{b.batchCode}</Link> <DemoTag show={b.demo} />
              </td>
              <td>
                <Badge value={b.outcome} />
              </td>
              {[b.missing, b.extra, b.duplicateGroups, b.amountMismatches, b.countDelta].map((v, i) => (
                <td key={i}>{num(v)}</td>
              ))}
              <td>{shortTime(b.completedAt)}</td>
            </tr>
          ))}
        </Table>
      </details>
      <details className="disclosure">
        <summary>Freshness</summary>
        <Table caption="Freshness" head={['Batch', 'Source', 'Status', 'Finding', 'Measured as of']}>
          {d.freshness.map((f) => (
            <tr key={`${f.runId}-${f.scope}`}>
              <td>{f.batchCode}</td>
              <td>{f.scope === 'REFERENCE' ? side.reference : side.downstream}</td>
              <td>
                <Badge value={f.status} />
              </td>
              <td>{f.summary}</td>
              <td>{utc(f.asOf)}</td>
            </tr>
          ))}
        </Table>
      </details>
    </section>
  );
}

export function Overview() {
  const { dashboard } = useWorkspace();
  const { reload } = dashboard;
  // The shared copy may be up to one polling interval old.
  useEffect(reload, [reload]);
  if (!dashboard.data) {
    return (
      <>
        <PageHead title="Overview" />
        <Load from={dashboard}>{() => null}</Load>
      </>
    );
  }
  return (
    <>
      {dashboard.error && <ErrorNote error={dashboard.error} retry={dashboard.reload} />}
      <Dashboard d={dashboard.data} />
    </>
  );
}
