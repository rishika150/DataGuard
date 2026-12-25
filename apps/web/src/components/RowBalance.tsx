import { useId } from 'react';
import { describeBalance, type RowBalance, signed } from '../lib/reconciliation';
import { waterfall, wrapLabel } from '../lib/waterfall';
import { num } from './format';

const PLOT = { left: 42, right: 466, top: 19, bottom: 157 };
const INSIDE = 30;

const NOTE_WORDS = {
  missing: 'missing',
  unexpected: 'unexpected',
  referenceExcess: 'excess reference rows',
  downstreamExcess: 'excess duplicate rows',
  referenceUnusable: 'reference rows without a key',
  downstreamUnusable: 'rows without a key',
} as const;

/** Bars run from the difference before a step to the difference after it, so they always meet end to end. */
function Chart({ balance }: { balance: RowBalance }) {
  const id = useId();
  const chart = waterfall(balance);
  if (!chart) return null;
  const { bars, ticks } = chart;
  const [high = 0, low = 0] = [ticks[0], ticks.at(-1)];
  const y = (v: number) => PLOT.top + ((high - v) / (high - low)) * (PLOT.bottom - PLOT.top);
  const slot = (PLOT.right - PLOT.left) / bars.length;
  const width = Math.min(92, slot * 0.66);
  const center = (i: number) => PLOT.left + slot * (i + 0.5);
  return (
    <svg className="chart" role="img" aria-label={describeBalance(balance)} viewBox="0 0 480 214">
      <defs>
        <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(40)">
          <rect width="6" height="6" fill="#8370eb" />
          <path d="M0 0V6" stroke="#a695ff" strokeWidth="3" />
        </pattern>
      </defs>
      {ticks.map((t) => (
        <g key={t}>
          <text x="9" y={y(t) + 4}>
            {signed(t).replace('+', '')}
          </text>
          <path className={t === 0 ? 'axis zero' : 'axis'} d={`M${PLOT.left} ${y(t)}H${PLOT.right}`} />
        </g>
      ))}
      {bars.slice(0, -1).map((b, i) => (
        <path key={b.key} className="join" d={`M${center(i) + width / 2} ${y(b.to)}H${center(i + 1) - width / 2}`} />
      ))}
      {bars.map((b, i) => {
        const [top, bottom] = [y(Math.max(b.from, b.to)), y(Math.min(b.from, b.to))];
        const height = Math.max(2, bottom - top);
        const inside = height >= INSIDE;
        const labelY = inside ? top + height / 2 + 6 : top > PLOT.top + 18 ? top - 11 : top + height + 19;
        return (
          <g key={b.key} textAnchor="middle">
            <rect
              className={b.key === 'net' ? undefined : b.delta < 0 ? 'loss' : 'gain'}
              fill={b.key === 'net' ? `url(#${id})` : undefined}
              x={center(i) - width / 2}
              y={top}
              width={width}
              height={height}
              rx={inside ? 4 : Math.min(3, height / 2)}
            />
            <text className={inside ? 'value inside' : 'value'} x={center(i)} y={labelY}>
              {signed(b.delta)}
            </text>
            {wrapLabel(b.label, Math.floor(slot / 6.4)).map((line, n) => (
              <text key={line} x={center(i)} y={(bars.length > 4 ? 180 : 189) + n * 14}>
                {line}
              </text>
            ))}
          </g>
        );
      })}
    </svg>
  );
}

/** Both totals from zero, used when there is no difference to break down or no supported way to break it down. */
function Totals({ balance, names }: { balance: Exclude<RowBalance, { kind: 'unavailable' }>; names: { reference: string; downstream: string } }) {
  const most = Math.max(1, balance.referenceRows, balance.downstreamRows);
  return (
    <div className="totals" role="img" aria-label={describeBalance(balance)}>
      {([[names.reference, balance.referenceRows], [names.downstream, balance.downstreamRows]] as const).map(([name, rows], i) => (
        <div key={i}>
          <span>{name}</span>
          <strong>{num(rows)} rows</strong>
          <svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">
            <rect className="track" width="100" height="10" />
            <rect className={i === 0 ? 'fill reference' : 'fill'} width={(rows / most) * 100} height="10" />
          </svg>
        </div>
      ))}
    </div>
  );
}

export function RowBalanceView({ balance, names }: { balance: RowBalance; names: { reference: string; downstream: string } }) {
  if (balance.kind === 'unavailable') return <p className="empty">{balance.reason}. No row comparison is available.</p>;
  const broken = balance.kind === 'exact' && balance.steps.length > 0;
  return (
    <>
      <div className="chart-wrap">{broken ? <Chart balance={balance} /> : <Totals balance={balance} names={names} />}</div>
      <p className="panel-note">
        {broken ? (
          <>
            {num(balance.referenceRows)} reference{' '}
            {balance.steps.map((s) => `${s.delta < 0 ? '−' : '+'} ${num(Math.abs(s.delta))} ${NOTE_WORDS[s.key]} `)}={' '}
            <b>{num(balance.downstreamRows)} received</b>
          </>
        ) : balance.kind === 'exact' ? (
          <>Both sources hold the same number of rows, with no missing, unexpected or duplicate rows.</>
        ) : (
          <>
            Net difference <b>{signed(balance.net)}</b>. {balance.reason}.
          </>
        )}
      </p>
    </>
  );
}
