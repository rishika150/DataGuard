import type { Page, SourceDetailDto, SourceDto } from '@dataguard/contracts';
import { Link, useParams } from 'react-router-dom';
import { useApi } from '../api/hooks';
import { duration, label, utc } from '../components/format';
import { SourceRoute } from '../components/Route';
import { Badge, Empty, Facts, Load, MoreLink, PageHead, Panel, Table } from '../components/ui';
import { useWorkspace } from '../workspace';

/** Only the most recent contact is stored, so a failed one does not say when the source last answered. */
function contact(s: SourceDto): string {
  if (!s.lastHealth) return 'Never';
  return s.lastHealth.ok ? utc(s.lastHealth.checkedAt) : `Failed ${utc(s.lastHealth.checkedAt)}`;
}

export function Sources() {
  const { roleOf, sides, dashboard } = useWorkspace();
  const sources = useApi<Page<SourceDto>>('/sources?pageSize=100');
  const dataset = dashboard.data?.recentRuns[0]?.datasetId;
  return (
    <>
      <PageHead title="Sources" />
      {dataset && <SourceRoute side={sides(dataset)} />}
      <Panel title="Source access" aside={<span className="small muted">Read-only connections</span>}>
        <Load from={sources}>
          {(d) => (
            <Table caption="Configured sources" head={['System', 'Database', 'Role', 'State', 'Last contact', '']}>
              {d.items.map((s) => (
                <tr key={s.id}>
                  <td>
                    <Link to={`/sources/${s.id}`}>{s.displayName}</Link>
                    <small className="cell-note">{s.statusNote}</small>
                  </td>
                  <td>{label(s.kind)}</td>
                  <td>{roleOf(s.id)}</td>
                  <td>
                    <Badge value={s.verificationState} />
                  </td>
                  <td>{contact(s)}</td>
                  <td>
                    <MoreLink to={`/sources/${s.id}`}>{s.verificationState === 'NOT_CONFIGURED' ? 'Details' : 'Schema'}</MoreLink>
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Load>
      </Panel>
      <p className="footnote">MongoDB does not declare a schema, so its fields are inferred from a bounded sample of documents.</p>
    </>
  );
}

export function SourceDetail() {
  const { id } = useParams();
  const { roleOf } = useWorkspace();
  const source = useApi<SourceDetailDto>(`/sources/${id}`);
  return (
    <Load from={source}>
      {(s) => (
        <>
          <PageHead title={s.displayName} badges={<Badge value={s.verificationState} />} />
          <p className="lead">{s.statusNote}</p>
          <section className="panel" aria-label="Connection">
            <Facts
              items={[
                ['Database', label(s.kind)],
                ['Role', roleOf(s.id)],
                ['Last contact', contact(s)],
                ['Ping latency', duration(s.lastHealth?.latencyMs ?? null)],
                ['Last error', s.lastHealth?.errorCode ? label(s.lastHealth.errorCode) : 'None'],
              ]}
            />
          </section>
          {s.snapshots.length === 0 && (
            <Panel title="Schema snapshot">
              <Empty>No schema has been captured. A snapshot is stored with each completed run.</Empty>
            </Panel>
          )}
          {s.snapshots.map((snap) => (
            <Panel key={snap.id} title="Schema snapshot" aside={<span className="small muted">{utc(snap.observedAt)}</span>}>
              <p className={snap.sampling.inferred ? 'callout warn inner' : 'panel-note'}>{snap.sampling.note}</p>
              <Table caption="Fields" head={['Field', 'Observed type', 'May be null or absent']}>
                {snap.fields.map((f) => (
                  <tr key={f.name}>
                    <td className="id">{f.name}</td>
                    <td>{f.types.map(label).join(', ')}</td>
                    <td>{f.nullable ? 'Yes' : 'No'}</td>
                  </tr>
                ))}
              </Table>
              <p className="panel-note">Fingerprint {snap.fingerprint.slice(0, 16)}</p>
            </Panel>
          ))}
        </>
      )}
    </Load>
  );
}
