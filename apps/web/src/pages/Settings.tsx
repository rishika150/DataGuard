import type { CheckDefinitionDto, Page, ScheduleDto } from '@dataguard/contracts';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { useAction, useApi } from '../api/hooks';
import { label, utc } from '../components/format';
import { Badge, ErrorNote, Load, PageHead, Panel, Table } from '../components/ui';

export function Settings() {
  const schedules = useApi<Page<ScheduleDto>>('/schedules', () => 15_000);
  const checks = useApi<Page<CheckDefinitionDto>>('/checks?pageSize=100');
  const { pending, error, run } = useAction();
  const toggle = (s: ScheduleDto) =>
    run(s.id, async () => {
      await api.patch(`/schedules/${s.id}`, { enabled: !s.enabled });
      schedules.reload();
    });
  return (
    <>
      <PageHead title="Settings" />
      <Panel title="Schedules">
        <p className="panel-note">Slots missed while the worker is down are skipped, not replayed.</p>
        {error && <ErrorNote error={error} />}
        <Load from={schedules}>
          {(d) => (
            <Table caption="Schedules" head={['Batch', 'Interval', 'Enabled', 'Next due', 'Last run']}>
              {d.items.map((s) => (
                <tr key={s.id}>
                  <td>{s.batchCode}</td>
                  <td>Every {s.intervalSeconds / 60} min</td>
                  <td>
                    <button
                      type="button"
                      className="switch"
                      role="switch"
                      aria-checked={s.enabled}
                      aria-label={`Schedule for ${s.batchCode}`}
                      disabled={pending !== null}
                      onClick={() => void toggle(s)}
                    >
                      {s.enabled ? 'On' : 'Off'}
                    </button>
                  </td>
                  <td>{s.enabled ? utc(s.nextDueAt) : 'Not scheduled'}</td>
                  <td>{s.lastRunId ? <Link to={`/runs/${s.lastRunId}`}>{utc(s.lastRunAt)}</Link> : 'Never'}</td>
                </tr>
              ))}
            </Table>
          )}
        </Load>
      </Panel>
      <Panel title="Check rules">
        <Load from={checks}>
          {(d) => (
            <Table caption="Check rules" className="start" head={['Check', 'Version', 'Status', 'Rule']}>
              {d.items.map((c) => (
                <tr key={c.id}>
                  <td>{label(c.code)}</td>
                  <td>{c.version}</td>
                  <td>
                    <Badge value={c.enabled ? 'ENABLED' : 'DISABLED'} />
                  </td>
                  <td>{c.description}</td>
                </tr>
              ))}
            </Table>
          )}
        </Load>
      </Panel>
    </>
  );
}
