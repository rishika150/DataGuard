import { ORDER_STATUSES } from '@dataguard/contracts';
import { AFFECTED_BATCH, DEMO_AS_OF, DEMO_ROWS } from '../sources/catalog';

export interface OrderRow {
  row_id: string;
  order_id: string;
  batch_id: string;
  business_date: string;
  updated_at: Date;
  amount_minor: number;
  status: string;
}

export const orderId = (i: number) => `ORD-${String(i).padStart(6, '0')}`;
const between = (i: number, lo: number, hi: number) => i >= lo && i <= hi;

/** Synthetic orders derived only from their index, so every seed is identical. */
export function referenceRows(batch: string, count = DEMO_ROWS): OrderRow[] {
  const asOf = Date.parse(DEMO_AS_OF);
  return Array.from({ length: count }, (_, k) => {
    const i = k + 1;
    return {
      row_id: `${batch}:${String(i).padStart(6, '0')}`,
      order_id: orderId(i),
      batch_id: batch,
      business_date: '2026-12-23',
      updated_at: new Date(asOf - (1 + (i % 1200)) * 60_000),
      amount_minor: 1000 + ((i * 7919) % 500_000),
      status: ORDER_STATUSES[i % ORDER_STATUSES.length] ?? 'PLACED',
    };
  });
}

/** Affected batch: 1-30 missing, 31-35 duplicated, 36-47 with a changed amount. The sets are disjoint. */
export function downstreamRows(batch: string, count = DEMO_ROWS): OrderRow[] {
  const rows = referenceRows(batch, count);
  if (batch !== AFFECTED_BATCH) return rows;
  return rows.flatMap((row, k) => {
    const i = k + 1;
    if (between(i, 1, 30)) return [];
    if (between(i, 31, 35)) return [row, { ...row, row_id: `${row.row_id}:dup` }];
    if (between(i, 36, 47)) return [{ ...row, amount_minor: row.amount_minor + 101 }];
    return [row];
  });
}
