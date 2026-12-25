import type { Page, SourceDetailDto, SourceDto } from '@dataguard/contracts';
import { Link, useParams } from 'react-router-dom';
import { useApi } from '../api/hooks';
import { duration, label, utc } from '../components/format';
import { Badge, Empty, Facts, Load, PageHead, Panel, Table } from '../components/ui';

export function Sources() {
  const sources = useApi<Page<SourceDto>>('/sources?pageSize=100');
  return (
    <>
      <PageHead title="Sources" />
      <Load from={sources}>
        {(d) => (
          <Table caption="Configured sources" head={['Source', 'Type', 'Verification', 'Status', 'Last checked']}>
            {d.items.map((s) => (
              <tr key={s.id}>
                <td>
                  <Link to={`/sources/${s.id}`}>{s.displayName}</Link>
                </td>
                <td>{label(s.kind)}</td>
                <td>
                  <Badge value={s.verificationState} />
                </td>
                <td>{s.statusNote}</td>
                <td>{s.lastHealth ? utc(s.lastHealth.checkedAt) : 'Never'}</td>
              </tr>
            ))}
          </Table>
        )}
      </Load>
    </>
  );
}

export function SourceDetail() {
  const { id } = useParams();
  const source = useApi<SourceDetailDto>(`/sources/${id}`);
  return (
    <Load from={source}>
      {(s) => (
        <>
          <PageHead title={s.displayName} />
          <Facts
            items={[
              ['Type', label(s.kind)],
              ['Verification', <Badge key="v" value={s.verificationState} />],
              ['Status', s.statusNote],
              ['Last checked', s.lastHealth ? utc(s.lastHealth.checkedAt) : 'Never'],
              ['Ping latency', duration(s.lastHealth?.latencyMs ?? null)],
              ['Last error', s.lastHealth?.errorCode ? label(s.lastHealth.errorCode) : 'None'],
            ]}
          />
          {s.snapshots.length === 0 && (
            <Panel title="Schema snapshot">
              <Empty>No schema has been captured. A snapshot is stored with each completed run.</Empty>
            </Panel>
          )}
          {s.snapshots.map((snap) => (
            <Panel key={snap.id} title="Schema snapshot" aside={<span className="muted small">{utc(snap.observedAt)}</span>}>
              <p className={snap.sampling.inferred ? 'note warn' : 'muted'}>{snap.sampling.note}</p>
              <Table caption="Fields" head={['Field', 'Observed type', 'May be null or absent']}>
                {snap.fields.map((f) => (
                  <tr key={f.name}>
                    <td className="mono">{f.name}</td>
                    <td>{f.types.map(label).join(', ')}</td>
                    <td>{f.nullable ? 'Yes' : 'No'}</td>
                  </tr>
                ))}
              </Table>
              <p className="muted small mono">Fingerprint {snap.fingerprint.slice(0, 16)}</p>
            </Panel>
          ))}
        </>
      )}
    </Load>
  );
}
