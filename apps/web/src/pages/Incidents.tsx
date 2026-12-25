import {
  type AiStatus,
  type CreateInvestigationResponse,
  INCIDENT_STATUSES,
  type IncidentDetailDto,
  type IncidentDto,
  type IncidentStatus,
  type InvestigationDto,
  type Page,
  SEVERITIES,
  type Severity,
} from '@dataguard/contracts';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, query } from '../api/client';
import { useAction, useApi } from '../api/hooks';
import { useSession } from '../auth/session';
import { label, shortTime, utc } from '../components/format';
import { EvidenceView, ResultList } from '../components/results';
import { SourceRoute } from '../components/Route';
import { Badge, DemoTag, Empty, ErrorNote, IncidentRow, Load, PageHead, Pager, Panel, Select } from '../components/ui';
import { checkName, findingLine, findingText, findingTitle, incidentFinding, originText, summaryText } from '../lib/findings';
import { type Side, useWorkspace } from '../workspace';

export function Incidents() {
  const { sides } = useWorkspace();
  const [filter, setFilter] = useState<{ status: IncidentStatus | ''; severity: Severity | ''; page: number }>({
    status: '',
    severity: '',
    page: 1,
  });
  const incidents = useApi<Page<IncidentDto>>(`/incidents${query(filter)}`, () => 15_000);
  return (
    <>
      <PageHead title="Incidents" />
      <p className="lead">Each failed check in each run opens its own incident. Repeated failures are not merged.</p>
      <Panel
        title="Incident list"
        aside={
          <div className="filters">
            <Select
              label="Status"
              value={filter.status}
              options={INCIDENT_STATUSES}
              onChange={(status) => setFilter({ ...filter, status, page: 1 })}
            />
            <Select
              label="Severity"
              value={filter.severity}
              options={SEVERITIES.filter((s) => s !== 'INFO')}
              onChange={(severity) => setFilter({ ...filter, severity, page: 1 })}
            />
          </div>
        }
      >
        <Load from={incidents}>
          {(d) =>
            d.items.length === 0 ? (
              <Empty>{filter.status || filter.severity ? 'No incidents match these filters.' : 'No incident has been opened.'}</Empty>
            ) : (
              <>
                <ul className="rows">
                  {d.items.map((i) => (
                    <IncidentRow
                      key={i.id}
                      to={`/incidents/${i.id}`}
                      severity={i.severity}
                      title={findingTitle(incidentFinding(i), sides(i.datasetId))}
                      detail={`${findingLine(incidentFinding(i), sides(i.datasetId))} · ${i.batchCode}${i.demo ? ' (demo)' : ''}`}
                    >
                      <time dateTime={i.createdAt}>{shortTime(i.createdAt)} UTC</time>
                      <Badge value={i.status} />
                    </IncidentRow>
                  ))}
                </ul>
                <Pager {...d} onPage={(page) => setFilter({ ...filter, page })} />
              </>
            )
          }
        </Load>
      </Panel>
    </>
  );
}

const by = (who: string | null) => (who ? ` by ${who}` : '');

/** Where the incident stands. Each step is filled in only from a recorded time. */
function Progress({ i }: { i: IncidentDetailDto }) {
  const steps: [string, string | null, string | null][] = [
    ['Opened', i.createdAt, null],
    ['Acknowledged', i.acknowledgedAt, i.acknowledgedBy],
    ['Resolved', i.resolvedAt, i.resolvedBy],
  ];
  return (
    <ol className="panel progress" aria-label="Progress">
      {steps.map(([name, at, who]) => (
        <li key={name} className={at ? 'done' : undefined}>
          <strong>{name}</strong>
          <small>{at ? `${utc(at)}${by(who)}` : i.status === 'RESOLVED' ? 'Skipped' : 'Not yet'}</small>
        </li>
      ))}
    </ol>
  );
}

export function IncidentDetail() {
  const { id } = useParams();
  const { can } = useSession();
  const { sides, dashboard } = useWorkspace();
  const incident = useApi<IncidentDetailDto>(`/incidents/${id}`);
  const [note, setNote] = useState('');
  const { pending, error, run } = useAction();
  const act = (name: string, body?: unknown) =>
    run(name, async () => {
      await api.post(`/incidents/${id}/${name}`, body);
      incident.reload();
      dashboard.reload();
    });
  return (
    <Load from={incident}>
      {(i) => {
        const side = sides(i.run.datasetId);
        return (
          <>
            <PageHead
              title={findingTitle(i.result, side)}
              badges={
                <div className="run-state">
                  <Badge value={i.severity} />
                  <span data-testid="incident-status">
                    <Badge value={i.status} />
                  </span>
                  <DemoTag show={i.demo} />
                </div>
              }
            >
              <Link className="btn" to={`/runs/${i.runId}`}>
                View run of {i.batchCode} <span aria-hidden="true">→</span>
              </Link>
              {can('OPERATOR') && i.status === 'OPEN' && (
                <button type="button" className="btn primary" disabled={pending !== null} onClick={() => void act('acknowledge')}>
                  Acknowledge
                </button>
              )}
            </PageHead>
            <SourceRoute side={side} />
            <p className="meta">
              {checkName(i.result, side)} · {i.batchCode} · rule version {i.result.ruleVersion}
            </p>
            {error && <ErrorNote error={error} />}
            <Progress i={i} />
            <Panel title="What was found">
              <div className="result-body pad">
                <p>{findingText(i.result, side)}</p>
                <EvidenceView result={i.result} names={side} />
              </div>
            </Panel>
            <Panel title="What this means" aside={<span className="badge neutral">Rule-based</span>}>
              <div className="pad prose">
                <p>{i.report.explanation}</p>
                <h3>Suggested next steps</h3>
                <ol>
                  {i.report.nextSteps.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ol>
                {i.report.queryTemplates.length > 0 && (
                  <details className="raw">
                    <summary>Read-only queries to run yourself</summary>
                    {i.report.queryTemplates.map((t) => (
                      <figure key={t.source + t.text}>
                        <figcaption>
                          {label(t.source)}: {t.label}
                        </figcaption>
                        <pre>{t.text}</pre>
                      </figure>
                    ))}
                  </details>
                )}
              </div>
            </Panel>
            <Investigations incidentId={i.id} side={side} />
            {i.resolutionNote && (
              <Panel title="Resolution">
                <p className="pad">{i.resolutionNote}</p>
              </Panel>
            )}
            {can('OPERATOR') && i.status !== 'RESOLVED' && (
              <Panel title="Close this incident">
                <form
                  className="form-row pad"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act('resolve', { note });
                  }}
                >
                  <label className="field grow">
                    <span>Resolution note</span>
                    <input required maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
                  </label>
                  <button className="btn primary" disabled={pending !== null || !note.trim()}>
                    Resolve
                  </button>
                </form>
              </Panel>
            )}
          </>
        );
      }}
    </Load>
  );
}

function Investigations({ incidentId, side }: { incidentId: string; side: Side }) {
  const { can } = useSession();
  const list = useApi<Page<InvestigationDto>>(`/incidents/${incidentId}/investigations`, (d) =>
    d.items.some((v) => v.inProgress) ? 1500 : null,
  );
  const [ai, setAi] = useState<AiStatus | null>(null);
  const { pending, error, run } = useAction();
  const act = (key: string, path: string) =>
    run(key, async () => {
      await api.post(path);
      list.reload();
    });
  const propose = () =>
    run('propose', async () => {
      const r = await api.post<CreateInvestigationResponse>(`/incidents/${incidentId}/investigations`, {});
      setAi(r.ai);
      list.reload();
    });
  return (
    <Panel
      title="Investigation"
      aside={
        can('OPERATOR') && (
          <button type="button" className="btn" disabled={pending !== null} onClick={() => void propose()}>
            {pending === 'propose' ? 'Preparing…' : 'Propose a diagnostic'}
          </button>
        )
      }
    >
      <p className="panel-note">
        A proposal is one predefined, read-only diagnostic. It runs only after an operator approves it, and only once.
      </p>
      {ai && <p className="callout inner">{ai.message}</p>}
      {error && <ErrorNote error={error} />}
      <Load from={list}>
        {(d) =>
          d.items.length === 0 ? (
            <Empty>No investigation has been proposed.</Empty>
          ) : (
            <ul className="investigations">
              {d.items.map((v) => (
                <li key={v.id} data-testid="investigation">
                  <p className="run-state">
                    <strong>{label(v.plan.operation)}</strong> <Badge value={v.state} />{' '}
                    <span className="badge neutral">{originText(v)}</span>
                  </p>
                  <p>{v.rationale}</p>
                  <p className="muted small">Proposed {utc(v.createdAt)}</p>
                  {can('OPERATOR') && v.state === 'PROPOSED' && (
                    <button type="button" className="btn" disabled={pending !== null} onClick={() => void act(v.id, `/investigations/${v.id}/approve`)}>
                      Approve
                    </button>
                  )}
                  {can('OPERATOR') && v.state === 'APPROVED' && (
                    <button
                      type="button"
                      className="btn primary"
                      disabled={pending !== null || v.inProgress}
                      onClick={() => void act(v.id, `/investigations/${v.id}/execute`)}
                    >
                      {pending === v.id || v.inProgress ? 'Executing…' : 'Execute read-only check'}
                    </button>
                  )}
                  {v.result && (
                    <div className="investigation-result">
                      <p>{v.result.results.length ? v.result.results.filter((r) => r.code !== 'CONNECTIVITY').map((r) => summaryText(r, side)).join('. ') : v.result.summary}</p>
                      <p className="muted small">
                        {v.result.sourceRead ? 'Sources were read' : 'No source was read'}, finished {utc(v.executedAt)}
                      </p>
                      <ResultList results={v.result.results} names={side} />
                      {v.result.executedReads.map((r) => (
                        <figure key={r.source + r.text}>
                          <figcaption>{label(r.source)}: executed read, values bound separately</figcaption>
                          <pre>{r.text}</pre>
                        </figure>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </Load>
    </Panel>
  );
}
