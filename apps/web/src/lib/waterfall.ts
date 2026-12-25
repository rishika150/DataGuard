import type { BalanceStep, RowBalance } from './reconciliation';

export interface Bar {
  key: BalanceStep['key'] | 'net';
  label: string;
  delta: number;
  /** Differences from the reference total, before and after this bar. */
  from: number;
  to: number;
}
export interface Waterfall {
  bars: Bar[];
  /** Evenly spaced axis values, highest first. They always include zero and cover every bar. */
  ticks: number[];
}

const AXIS_LABELS: Record<BalanceStep['key'], string> = {
  missing: 'Missing IDs',
  unexpected: 'Unexpected IDs',
  referenceExcess: 'Excess reference rows',
  downstreamExcess: 'Excess rows',
  referenceUnusable: 'Reference rows, no key',
  downstreamUnusable: 'Rows without key',
};

function interval(range: number): number {
  const power = 10 ** Math.floor(Math.log10(range / 3));
  const step = [1, 2, 5, 10].find((m) => range / (m * power) <= 4) ?? 10;
  return Math.max(1, step * power);
}

/** Places an exact row balance on an axis of differences from the reference. Null when nothing changed the total. */
export function waterfall(balance: RowBalance): Waterfall | null {
  if (balance.kind !== 'exact' || balance.steps.length === 0) return null;
  const base = balance.referenceRows;
  const bars: Bar[] = balance.steps.map((s) => ({ key: s.key, label: AXIS_LABELS[s.key], delta: s.delta, from: s.from - base, to: s.to - base }));
  bars.push({ key: 'net', label: 'Net difference', delta: balance.net, from: 0, to: balance.net });
  const values = bars.flatMap((b) => [b.from, b.to]);
  const [low, high] = [Math.min(0, ...values), Math.max(0, ...values)];
  const step = interval(high - low);
  const ticks: number[] = [];
  for (let i = Math.ceil(high / step); i >= Math.floor(low / step); i--) ticks.push(i * step || 0);
  return { bars, ticks };
}

/** Breaks an axis label into lines of at most `width` characters where the words allow it. */
export function wrapLabel(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(' ')) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + word.length < width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}
