import { AUDIT_ENTITY_TYPES, type AuditDto, type AuditEntityType, type Page } from '@dataguard/contracts';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { query } from '../api/client';
import { useApi } from '../api/hooks';
import { useSession } from '../auth/session';
import { label, shortTime } from '../components/format';
import { Empty, Load, PageHead, Pager, Panel, Select, Table } from '../components/ui';

const PATHS: Partial<Record<AuditEntityType, string>> = { RUN: '/runs/', INCIDENT: '/incidents/' };

export function Audit() {
  const { can } = useSession();
  const full = can('OPERATOR');
  const [filter, setFilter] = useState<{ entityType: AuditEntityType | ''; page: number }>({ entityType: '', page: 1 });
  const audit = useApi<Page<AuditDto>>(`/audit${query(filter)}`);
  return (
    <>
      <PageHead title="Audit" />
      <p className="lead">
        Recorded actions, newest first.{!full && ' Actor names and trace IDs are visible to operators only.'}
      </p>
      <Panel
        title="Events"
        aside={
          <Select
            label="Record type"
            value={filter.entityType}
            options={AUDIT_ENTITY_TYPES}
            onChange={(entityType) => setFilter({ entityType, page: 1 })}
          />
        }
      >
        <Load from={audit}>
          {(d) =>
            d.items.length === 0 ? (
              <Empty>No events match this filter.</Empty>
            ) : (
              <>
                <Table caption="Audit events" className="start" head={['Time · UTC', 'Event', 'Details', ...(full ? ['Actor', 'Trace ID'] : [])]}>
                  {d.items.map((e) => {
                    const base = PATHS[e.entityType];
                    return (
                      <tr key={e.id} data-action={e.action}>
                        <td className="time">
                          <time dateTime={e.createdAt}>{shortTime(e.createdAt)}</time>
                        </td>
                        <td>{label(e.action)}</td>
                        <td>{base ? <Link to={base + e.entityId}>{e.summary}</Link> : e.summary}</td>
                        {full && (
                          <>
                            <td>{e.actor ?? 'System'}</td>
                            <td className="trace">{e.requestId ?? 'None'}</td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                </Table>
                <Pager {...d} onPage={(page) => setFilter({ ...filter, page })} />
              </>
            )
          }
        </Load>
      </Panel>
    </>
  );
}
