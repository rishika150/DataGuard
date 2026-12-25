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
import { useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, query } from '../api/client';
import { useAction, useApi } from '../api/hooks';
import { useSession } from '../auth/session';
import { duration, label, metricText, utc } from '../components/format';
import { ResultList } from '../components/results';
import { RunTable } from '../components/RunTable';
import { Badge, DemoTag, Empty, ErrorNote, Facts, Load, PageHead, Pager, Panel, Select } from '../components/ui';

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
            <button type="button" className="primary" disabled={pending !== null} onClick={() => void run('start', start)}>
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
            <div className="form-row">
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
  const [filter, setFilter] = useState<{ state: RunState | ''; outcome: CheckStatus | ''; page: number }>({ state: '', outcome: '', page: 1 });
  const runs = useApi<Page<RunDto>>(`/runs${query(filter)}`, (d) => (d.items.some((r) => live(r.state)) ? 1500 : 15_000));
  return (
    <>
      <PageHead title="Runs" />
      {can('OPERATOR') ? <StartRun /> : <p className="note">You have read-only access. An operator can start runs.</p>}
      <div className="form-row">
        <Select label="State" value={filter.state} options={RUN_STATES} onChange={(state) => setFilter({ ...filter, state, page: 1 })} />
        <Select
          label="Outcome"
          value={filter.outcome}
          options={CHECK_STATUSES}
          onChange={(outcome) => setFilter({ ...filter, outcome, page: 1 })}
        />
      </div>
      <Load from={runs}>
        {(d) =>
          d.items.length === 0 ? (
            <Empty>No runs match these filters.</Empty>
          ) : (
            <>
              <RunTable runs={d.items} />
              <Pager {...d} onPage={(page) => setFilter({ ...filter, page })} />
            </>
          )
        }
      </Load>
    </>
  );
}

export function RunDetail() {
  const { id } = useParams();
  const run = useApi<RunDetailDto>(`/runs/${id}`, (r) => (live(r.state) ? 1000 : null));
  return (
    <Load from={run}>
      {(r) => {
        const codeByResult = new Map(r.results.map((c) => [c.id, `${c.code}:${c.scope}`]));
        const incidents = Object.fromEntries(r.incidents.map((i) => [codeByResult.get(i.checkResultId) ?? '', i.id]));
        return (
          <>
            <PageHead
              title={
                <>
                  Run of {r.batchCode} <DemoTag show={r.demo} />
                </>
              }
            />
            <div aria-live="polite" className="run-state">
              <Badge value={r.state} /> {r.outcome && <Badge value={r.outcome} />}
              {live(r.state) && <span className="muted">Checks are in progress. This page updates by itself.</span>}
              {r.state === 'COMPLETED' && r.investigationRequired && <span>Investigation required</span>}
            </div>
            {r.state === 'FAILED' && (
              <p className="note bad">The worker could not finish this run, so it has no check results. {r.errorSummary}</p>
            )}
            {r.demo && <p className="note">Synthetic demo data. Freshness is measured against a fixed time, not the current time.</p>}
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
            {r.results.length > 0 && (
              <Panel title="Check results">
                <ResultList results={r.results} incidents={incidents} />
              </Panel>
            )}
          </>
        );
      }}
    </Load>
  );
}
