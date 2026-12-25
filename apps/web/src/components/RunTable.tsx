import type { RunDto } from '@dataguard/contracts';
import { Link } from 'react-router-dom';
import { duration, label, shortTime } from './format';
import { Badge, DemoTag, MoreLink, Table } from './ui';

/** The compact form shows one status per run. The full form lists execution state apart from the data outcome. */
export const RunTable = ({ runs, full = false }: { runs: RunDto[]; full?: boolean }) => (
  <Table
    caption="Runs"
    head={['Batch', ...(full ? ['State'] : []), 'Outcome', 'Checks passed', ...(full ? ['Trigger'] : []), 'Duration', full ? 'Created · UTC' : 'Completed · UTC', '']}
  >
    {runs.map((r) => (
      <tr key={r.id}>
        <td>
          <Link to={`/runs/${r.id}`}>{r.batchCode}</Link> <DemoTag show={r.demo} />
        </td>
        {full && (
          <td>
            <Badge value={r.state} />
          </td>
        )}
        <td>
          {r.outcome ? (
            <Badge value={r.outcome} />
          ) : full ? (
            <span className="muted">{r.state === 'FAILED' ? 'No result' : 'Pending'}</span>
          ) : (
            <Badge value={r.state}>{r.state === 'FAILED' ? 'Did not finish' : label(r.state)}</Badge>
          )}
        </td>
        <td>{r.checksTotal ? `${r.checksPassed} / ${r.checksTotal}` : '–'}</td>
        {full && <td>{label(r.trigger)}</td>}
        <td>{r.durationMs === null ? '–' : duration(r.durationMs)}</td>
        <td>{full ? shortTime(r.createdAt) : r.completedAt ? shortTime(r.completedAt) : '–'}</td>
        <td>
          <MoreLink to={`/runs/${r.id}`}>View run</MoreLink>
        </td>
      </tr>
    ))}
  </Table>
);
