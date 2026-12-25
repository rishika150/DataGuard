import type { RunDto } from '@dataguard/contracts';
import { Link } from 'react-router-dom';
import { duration, label, utc } from './format';
import { Badge, DemoTag, Table } from './ui';

export const RunTable = ({ runs }: { runs: RunDto[] }) => (
  <Table caption="Runs" head={['Batch', 'State', 'Outcome', 'Trigger', 'Created', 'Duration']}>
    {runs.map((r) => (
      <tr key={r.id}>
        <td>
          <Link to={`/runs/${r.id}`}>{r.batchCode}</Link> <DemoTag show={r.demo} />
        </td>
        <td>
          <Badge value={r.state} />
        </td>
        <td>{r.outcome ? <Badge value={r.outcome} /> : <span className="muted">Pending</span>}</td>
        <td>{label(r.trigger)}</td>
        <td>{utc(r.createdAt)}</td>
        <td>{duration(r.durationMs)}</td>
      </tr>
    ))}
  </Table>
);
