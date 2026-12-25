import type { ReactNode } from 'react';
import type { RequestError } from '../api/client';
import type { Loaded } from '../api/hooks';
import { label } from './format';

const TONE: Record<string, string> = {
  PASS: 'good', HEALTHY: 'good', RESOLVED: 'good', EXECUTED: 'good', ACTIVE: 'good',
  WARN: 'warn', INCONCLUSIVE: 'warn', MEDIUM: 'warn', ACKNOWLEDGED: 'warn', STALE: 'warn',
  FAIL: 'bad', FAILED: 'bad', HIGH: 'bad', OPEN: 'bad', UNHEALTHY: 'bad', REJECTED: 'bad',
  ERROR: 'critical', CRITICAL: 'critical',
  RUNNING: 'info', QUEUED: 'info', PROPOSED: 'info', APPROVED: 'info',
};
/** Always carries text, so meaning never depends on colour alone. */
export const Badge = ({ value }: { value: string }) => <span className={`badge ${TONE[value] ?? 'neutral'}`}>{label(value)}</span>;
export const DemoTag = ({ show }: { show: boolean }) =>
  show ? (
    <span className="badge demo" title="Synthetic fixture data">
      DEMO
    </span>
  ) : null;

export const ErrorNote = ({ error, retry }: { error: RequestError; retry?: () => void }) => (
  <div className="note bad" role="alert">
    <p>{error.message}</p>
    {error.requestId && <p className="muted small">Request ID {error.requestId}</p>}
    {retry && (
      <button type="button" onClick={retry}>
        Try again
      </button>
    )}
  </div>
);

export function Load<T>({ from, children }: { from: Loaded<T>; children: (data: T) => ReactNode }) {
  if (from.data) {
    return (
      <>
        {from.error && <ErrorNote error={from.error} retry={from.reload} />}
        {children(from.data)}
      </>
    );
  }
  if (from.error) return <ErrorNote error={from.error} retry={from.reload} />;
  return (
    <div className="skeleton" role="status" aria-label="Loading">
      <i />
      <i />
      <i />
    </div>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;

export const Panel = ({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) => (
  <section className="panel" aria-label={title}>
    <header>
      <h2>{title}</h2>
      {aside}
    </header>
    {children}
  </section>
);

export const PageHead = ({ title, children }: { title: ReactNode; children?: ReactNode }) => (
  <div className="page-head">
    <h1>{title}</h1>
    {children && <div className="actions">{children}</div>}
  </div>
);

export const Table = ({ head, children, caption }: { head: string[]; children: ReactNode; caption: string }) => (
  <div className="table-wrap" tabIndex={0} role="region" aria-label={caption}>
    <table>
      <thead>
        <tr>
          {head.map((h) => (
            <th key={h} scope="col">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  </div>
);

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <nav className="pager" aria-label="Pagination">
      <span className="muted">
        {total.toLocaleString('en-US')} total, page {page} of {pages}
      </span>
      <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </button>
      <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next
      </button>
    </nav>
  );
}

export function Select<T extends string>(props: {
  label: string;
  value: T | '';
  options: readonly T[];
  onChange: (v: T | '') => void;
}) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <select value={props.value} onChange={(e) => props.onChange(e.target.value as T | '')}>
        <option value="">All</option>
        {props.options.map((o) => (
          <option key={o} value={o}>
            {label(o)}
          </option>
        ))}
      </select>
    </label>
  );
}

export const Facts = ({ items }: { items: [string, ReactNode][] }) => (
  <dl className="facts">
    {items.map(([k, v]) => (
      <div key={k}>
        <dt>{k}</dt>
        <dd>{v}</dd>
      </div>
    ))}
  </dl>
);
