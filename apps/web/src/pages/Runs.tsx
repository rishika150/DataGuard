import {
  type BatchDto,
  CHECK_STATUSES,
  type CheckStatus,
  type CreateRunResponse,
  type DatasetDto,
  type Page,
  RUN_STATES,
  type RunDetailDto,
  type RunDto,
  type RunState,
} from '@dataguard/contracts';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, query } from '../api/client';
import { useAction, useApi } from '../api/hooks';
import { useSession } from '../auth/session';
import { duration, label, metricText, num, utc } from '../components/format';
import { ResultList } from '../components/results';
import { SourceRoute } from '../components/Route';
import { RunTable } from '../components/RunTable';
import { Badge, Empty, ErrorNote, Facts, Load, PageHead, Pager, Panel, Select, type Stat, Stats } from '../components/ui';
import { healthyText, otherBatch } from '../lib/findings';
import { count, find, rowDeviation, signed } from '../lib/reconciliation';
import { type Side, useWorkspace } from '../workspace';

const live = (state: RunState) => state === 'QUEUED' || state === 'RUNNING';

function BatchPicker({ dataset }: { dataset: DatasetDto }) {
  const navigate = useNavigate();
  const batches = useApi<Page<BatchDto>>(`/datasets/${dataset.id}/batches?pageSize=100`);
  const [chosen, setChosen] = useState('');
  const { pending, error, run } = useAction();
  // Kept until the server answers, so retrying after a lost response cannot queue a second run.
  const attempt = useRef<{ batchId: string; key: string } | null>(null);
  return (
    <Load from={batches}>
      {(d) => {
        const batchId = chosen || d.items[0]?.id;
        if (!batchId) return <Empty>This dataset has no configured batches.</Empty>;
        const start = async () => {
          if (attempt.current?.batchId !== batchId) attempt.current = { batchId, key: crypto.randomUUID() };
          const created = await api.post<CreateRunResponse>(
            '/runs',
            { datasetId: dataset.id, batchId },
            { 'Idempotency-Key': attempt.current.key },
          );
          attempt.current = null;
          await navigate(`/runs/${created.id}`);
        };
        return (
          <>
            <label className="field">
              <span>Batch</span>
              <select value={batchId} onChange={(e) => setChosen(e.target.value)}>
                {d.items.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.batchCode}
                    {b.demo ? ' (demo)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn primary" disabled={pending !== null} onClick={() => void run('start', start)}>
              {pending ? 'Starting…' : 'Start run'}
            </button>
            {error && <ErrorNote error={error} />}
          </>
        );
      }}
    </Load>
  );
}

function StartRun() {
  const datasets = useApi<Page<DatasetDto>>('/datasets?pageSize=100');
  const [chosen, setChosen] = useState('');
  return (
    <Panel title="Start a run">
      <Load from={datasets}>
        {(d) => {
          const dataset = d.items.find((i) => i.id === chosen) ?? d.items[0];
          if (!dataset) return <Empty>No dataset is configured.</Empty>;
          return (
            <div className="form-row pad">
              <label className="field">
                <span>Dataset</span>
                <select value={dataset.id} onChange={(e) => setChosen(e.target.value)}>
                  {d.items.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.displayName}
                    </option>
                  ))}
                </select>
              </label>
              <BatchPicker key={dataset.id} dataset={dataset} />
            </div>
          );
        }}
      </Load>
    </Panel>
  );
}

export function Runs() {
  const { can } = useSession();
  const { sides, dashboard } = useWorkspace();
  const [filter, setFilter] = useState<{ state: RunState | ''; outcome: CheckStatus | ''; page: number }>({ state: '', outcome: '', page: 1 });
  const runs = useApi<Page<RunDto>>(`/runs${query(filter)}`, (d) => (d.items.some((r) => live(r.state)) ? 1500 : 15_000));
  // Named only while every listed run compares the same pair of sources.
  const listed = new Set((runs.data?.items.length ? runs.data.items : (dashboard.data?.recentRuns ?? [])).map((r) => r.datasetId));
  const [dataset] = listed.size === 1 ? listed : [];
  return (
    <>
      <PageHead title="Runs" />
      {dataset && <SourceRoute side={sides(dataset)} />}
      {can('OPERATOR') ? <StartRun /> : <p className="callout">You have read-only access. An operator can start runs.</p>}
      <Panel
        title="Run history"
        aside={
          <div className="filters">
            <Select label="State" value={filter.state} options={RUN_STATES} onChange={(state) => setFilter({ ...filter, state, page: 1 })} />
            <Select
              label="Outcome"
              value={filter.outcome}
              options={CHECK_STATUSES}
              onChange={(outcome) => setFilter({ ...filter, outcome, page: 1 })}
            />
          </div>
        }
      >
        <Load from={runs}>
          {(d) =>
            d.items.length === 0 ? (
              <Empty>{filter.state || filter.outcome ? 'No runs match these filters.' : 'No run has been requested.'}</Empty>
            ) : (
              <>
                <RunTable runs={d.items} full />
                <Pager {...d} onPage={(page) => setFilter({ ...filter, page })} />
              </>
            )
          }
        </Load>
      </Panel>
    </>
  );
}

function runFigures(r: RunDetailDto, side: Side): Stat[] {
  const rows = find(r.results, 'ROW_COUNT');
  const keys = find(r.results, 'KEY_COVERAGE');
  const amounts = find(r.results, 'AMOUNT_MATCH');
  const duplicates = find(r.results, 'DUPLICATE_KEYS', 'DOWNSTREAM');
  const [reference, downstream] = [count(rows, 'referenceRows'), count(rows, 'downstreamRows')];
  const none = 'Not established in this run';
  const note = (value: number | null, text: (v: string) => string) => (value === null ? none : text(num(value)));
  if (r.outcome === 'PASS') {
    return [
      { icon: 'database', label: 'Reference rows', value: num(reference), note: side.reference },
      { icon: 'database', label: 'Downstream rows', value: num(downstream), note: side.downstream },
      { icon: 'runs', label: 'Matching amounts', value: num(count(amounts, 'matching')), note: note(count(amounts, 'comparable'), (v) => `${v} compared`) },
      { icon: 'alert', label: 'Incidents', value: num(r.incidents.length), note: r.incidents.length ? 'Opened by this run' : 'None opened', tone: r.incidents.length ? undefined : 'good' },
    ];
  }
  const [missing, mismatches, groups] = [count(keys, 'missing'), count(amounts, 'mismatches'), count(duplicates, 'duplicateGroups')];
  const deviation = rowDeviation(r.results);
  const delta = deviation?.delta ?? null;
  return [
    { icon: 'alert', label: 'Missing orders', value: num(missing), note: note(count(keys, 'extra'), (v) => `${v} unexpected IDs`), tone: missing ? 'bad' : undefined },
    { icon: 'overview', label: 'Amount mismatches', value: num(mismatches), note: note(count(amounts, 'comparable'), (v) => `${v} compared`), tone: mismatches ? 'bad' : undefined },
    { icon: 'runs', label: 'Duplicate groups', value: num(groups), note: note(count(duplicates, 'excessRows'), (v) => `${v} excess rows`), tone: groups ? 'warn' : undefined },
    { icon: 'database', label: 'Row difference', value: delta === null ? 'n/a' : signed(delta), note: note(downstream, (v) => `${v} of ${num(reference)}`), tone: delta ? 'warn' : undefined },
  ];
}

export function RunDetail() {
  const { id } = useParams();
  const run = useApi<RunDetailDto>(`/runs/${id}`, (r) => (live(r.state) ? 1000 : null));
  return <Load from={run}>{(r) => <RunView r={r} />}</Load>;
}

function RunView({ r }: { r: RunDetailDto }) {
  const { sides, datasetName, dashboard } = useWorkspace();
  const { reload } = dashboard;
  useEffect(reload, [reload, r.state]);
  const side = sides(r.datasetId);
  const codeByResult = new Map(r.results.map((c) => [c.id, `${c.code}:${c.scope}`]));
  const incidents = Object.fromEntries(r.incidents.map((i) => [codeByResult.get(i.checkResultId) ?? '', i.id]));
  const other = otherBatch(dashboard.data?.latestByBatch ?? [], r);
  const passed = r.results.filter((c) => c.status === 'PASS').length;
  return (
    <>
      <PageHead
        title={`Run of ${r.batchCode}`}
        badges={
          <div aria-live="polite" className="run-state">
            <Badge value={r.state} /> {r.outcome && <Badge value={r.outcome} />}
            {live(r.state) && <span className="muted">Checks are in progress. This page updates by itself.</span>}
          </div>
        }
      >
        {r.state === 'COMPLETED' && other && (
          <Link className="btn" to={`/runs/${other.runId}`}>
            View {other.batchCode} <span aria-hidden="true">→</span>
          </Link>
        )}
      </PageHead>
      <SourceRoute side={side} />
      <p className="meta">
        {[
          datasetName(r.datasetId, r.datasetCode),
          r.completedAt ? `Finished ${utc(r.completedAt)}` : `Requested ${utc(r.createdAt)}`,
          r.durationMs !== null && duration(r.durationMs),
          r.results.length > 0 && `${passed} of ${r.results.length} checks passed`,
          r.investigationRequired && 'Investigation required',
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {r.state === 'FAILED' && (
        <p className="callout bad">The worker could not finish this run, so it has no check results. {r.errorSummary}</p>
      )}
      {r.results.length > 0 && (
        <>
          <Stats title="Run figures" items={runFigures(r, side)} />
          {r.outcome === 'PASS' && <p className="callout">{healthyText(r.results, r.batchCode)}</p>}
          <section className="panel" aria-label="Check results">
            <h2 className="sr">Check results</h2>
            <ResultList results={r.results} names={side} incidents={incidents} whole />
          </section>
        </>
      )}
      <section className="panel" aria-label="Execution">
        <details className="disclosure" open={r.results.length === 0}>
          <summary>Execution details</summary>
          <Facts
            items={[
              ['Dataset', r.datasetCode],
              ['Trigger', label(r.trigger)],
              ['Measured as of', utc(r.asOf)],
              ['Started', utc(r.startedAt)],
              ['Completed', utc(r.completedAt)],
              ['Duration', duration(r.durationMs)],
              ['Attempts', `${r.attemptCount} of ${r.maxAttempts}`],
              ...Object.entries(r.metrics ?? {}).map(([k, v]): [string, string] => [label(k), metricText(v)]),
            ]}
          />
        </details>
      </section>
      {r.demo && (
        <p className="footnote">Synthetic demo data. Freshness is measured against a fixed time, {utc(r.asOf)}, not the current time.</p>
      )}
    </>
  );
}
