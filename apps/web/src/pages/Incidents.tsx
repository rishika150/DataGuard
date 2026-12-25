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
import { label, utc } from '../components/format';
import { EvidenceView, ResultList } from '../components/results';
import { Badge, DemoTag, Empty, ErrorNote, Facts, Load, PageHead, Pager, Panel, Select, Table } from '../components/ui';

export function Incidents() {
  const [filter, setFilter] = useState<{ status: IncidentStatus | ''; severity: Severity | ''; page: number }>({
    status: '',
    severity: '',
    page: 1,
  });
  const incidents = useApi<Page<IncidentDto>>(`/incidents${query(filter)}`, () => 15_000);
  return (
    <>
      <PageHead title="Incidents" />
      <p className="muted">Each failed check in each run opens its own incident. Repeated failures are not merged.</p>
      <div className="form-row">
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
      <Load from={incidents}>
        {(d) =>
          d.items.length === 0 ? (
            <Empty>No incidents match these filters.</Empty>
          ) : (
            <>
              <Table caption="Incidents" head={['Incident', 'Severity', 'Status', 'Check', 'Batch', 'Opened']}>
                {d.items.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <Link to={`/incidents/${i.id}`}>{i.title}</Link>
                    </td>
                    <td>
                      <Badge value={i.severity} />
                    </td>
                    <td>
                      <Badge value={i.status} />
                    </td>
                    <td>{label(i.checkCode)}</td>
                    <td>
                      {i.batchCode} <DemoTag show={i.demo} />
                    </td>
                    <td>{utc(i.createdAt)}</td>
                  </tr>
                ))}
              </Table>
              <Pager {...d} onPage={(page) => setFilter({ ...filter, page })} />
            </>
          )
        }
      </Load>
    </>
  );
}

export function IncidentDetail() {
  const { id } = useParams();
  const { can } = useSession();
  const incident = useApi<IncidentDetailDto>(`/incidents/${id}`);
  const [note, setNote] = useState('');
  const { pending, error, run } = useAction();
  const act = (name: string, body?: unknown) =>
    run(name, async () => {
      await api.post(`/incidents/${id}/${name}`, body);
      incident.reload();
    });
  return (
    <Load from={incident}>
      {(i) => (
        <>
          <PageHead title={i.title} />
          <p className="run-state">
            <Badge value={i.severity} /> <span data-testid="incident-status"><Badge value={i.status} /></span> <DemoTag show={i.demo} />
          </p>
          <Facts
            items={[
              ['Check', `${label(i.checkCode)}, version ${i.result.ruleVersion}`],
              ['Scope', label(i.scope)],
              ['Run', <Link key="r" to={`/runs/${i.runId}`}>{i.batchCode}</Link>],
              ['Opened', utc(i.createdAt)],
              ['Acknowledged', i.acknowledgedAt ? `${utc(i.acknowledgedAt)}${i.acknowledgedBy ? ` by ${i.acknowledgedBy}` : ''}` : 'Not yet'],
              ['Resolved', i.resolvedAt ? `${utc(i.resolvedAt)}${i.resolvedBy ? ` by ${i.resolvedBy}` : ''}` : 'Not yet'],
            ]}
          />
          {i.resolutionNote && <p className="note">Resolution: {i.resolutionNote}</p>}
          {can('OPERATOR') && i.status !== 'RESOLVED' && (
            <Panel title="Update status">
              <div className="form-row">
                {i.status === 'OPEN' && (
                  <button type="button" disabled={pending !== null} onClick={() => void act('acknowledge')}>
                    Acknowledge
                  </button>
                )}
                <form
                  className="form-row grow"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act('resolve', { note });
                  }}
                >
                  <label className="field grow">
                    <span>Resolution note</span>
                    <input required maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
                  </label>
                  <button disabled={pending !== null || !note.trim()}>Resolve</button>
                </form>
              </div>
              {error && <ErrorNote error={error} />}
            </Panel>
          )}
          <Panel title="Evidence">
            <EvidenceView result={i.result} />
          </Panel>
          <Panel title="What this means" aside={<span className="badge neutral">Rule-based</span>}>
            <p>{i.report.explanation}</p>
            <h3>Suggested next steps</h3>
            <ol>
              {i.report.nextSteps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            {i.report.queryTemplates.map((t) => (
              <figure key={t.source + t.text}>
                <figcaption className="muted small">
                  {label(t.source)}: {t.label}
                </figcaption>
                <pre>{t.text}</pre>
              </figure>
            ))}
          </Panel>
          <Investigations incidentId={i.id} />
        </>
      )}
    </Load>
  );
}

function Investigations({ incidentId }: { incidentId: string }) {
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
    <Panel title="Investigation">
      <p className="muted">
        A proposal is one predefined, read-only diagnostic. It runs only after an operator approves it, and only once.
      </p>
      {can('OPERATOR') && (
        <button type="button" disabled={pending !== null} onClick={() => void propose()}>
          Propose a diagnostic
        </button>
      )}
      {ai && <p className="note">{ai.message}</p>}
      {error && <ErrorNote error={error} />}
      <Load from={list}>
        {(d) =>
          d.items.length === 0 ? (
            <Empty>No investigation has been proposed.</Empty>
          ) : (
            <ul className="investigations">
              {d.items.map((v) => (
                <li key={v.id} data-testid="investigation">
                  <p>
                    <strong>{label(v.plan.operation)}</strong> <Badge value={v.state} />{' '}
                    <span className="badge neutral">{v.origin === 'AI' ? `AI proposal, ${v.model}` : 'Deterministic, no AI'}</span>
                  </p>
                  <p>{v.rationale}</p>
                  <p className="muted small">Proposed {utc(v.createdAt)}</p>
                  {can('OPERATOR') && v.state === 'PROPOSED' && (
                    <button type="button" disabled={pending !== null} onClick={() => void act(v.id, `/investigations/${v.id}/approve`)}>
                      Approve
                    </button>
                  )}
                  {can('OPERATOR') && v.state === 'APPROVED' && (
                    <button
                      type="button"
                      className="primary"
                      disabled={pending !== null || v.inProgress}
                      onClick={() => void act(v.id, `/investigations/${v.id}/execute`)}
                    >
                      {pending === v.id || v.inProgress ? 'Executing…' : 'Execute read-only check'}
                    </button>
                  )}
                  {v.result && (
                    <div className="investigation-result">
                      <p>{v.result.summary}</p>
                      <p className="muted small">
                        {v.result.sourceRead ? 'Sources were read' : 'No source was read'}, finished {utc(v.executedAt)}
                      </p>
                      <ResultList results={v.result.results} />
                      {v.result.executedReads.map((r) => (
                        <figure key={r.source + r.text}>
                          <figcaption className="muted small">{label(r.source)}: executed read, values bound separately</figcaption>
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
