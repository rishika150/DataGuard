import { useId } from 'react';

const NODES = [[-240, 60], [-180, 90], [-231, 30], [175, 74], [196, 126], [-180, 5], [174, -40]] as const;
const AMBER = [9, 20, 22];
const WHITE = 15;

/** Decorative stack of data layers. It represents no measurement, so it is hidden from assistive technology. */
export function DatabaseArt() {
  const id = useId();
  const url = (name: string) => `url(#${id}${name})`;
  return (
    <svg className="art" viewBox="0 0 550 235" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}glass`} x2="1" y2="1">
          <stop stopColor="#b4aeff" />
          <stop offset=".5" stopColor="#765ef1" />
          <stop offset="1" stopColor="#4e32c0" />
        </linearGradient>
        <linearGradient id={`${id}lip`}>
          <stop stopColor="#5132b9" />
          <stop offset=".49" stopColor="#c2b6ff" />
          <stop offset=".51" stopColor="#9783ff" />
          <stop offset="1" stopColor="#43259f" />
        </linearGradient>
        <pattern id={`${id}mesh`} width="56" height="28" patternUnits="userSpaceOnUse">
          <path d="M0 0 56 28M0 28 56 0" stroke="#c8bbff" strokeOpacity=".19" fill="none" strokeWidth=".75" />
        </pattern>
        <g id={`${id}sheet`}>
          <path fill={url('lip')} d="M-125 0v7l125 63 125-63V0Z" />
          <path d="M-125 0 0-63 125 0 0 63Z" fill={url('glass')} stroke="#cbc8ff" strokeWidth="1.3" />
          <path d="M-125 0 0-63 125 0 0 63Z" fill={url('mesh')} />
        </g>
      </defs>
      <rect x="48" y="-20" width="552" height="275" fill={url('mesh')} />
      <g transform="translate(312 75)">
        <g fill="none" stroke="#b6a9ff" strokeWidth="1.1">
          <path d="M-310 95 -240 60 -180 90 -100 50M-285 3 -231 30 -180 5 -100 45M98 35 175 74 284 19M87 71 196 126 250 99" />
          <path strokeDasharray="4 4" d="m-207-55 160 80M75 10l172-86" />
        </g>
        <g fill="#dcd7ff" stroke="#8878ec" strokeWidth="2">
          {NODES.map(([x, y]) => (
            <circle key={`${x},${y}`} cx={x} cy={y} r="4" />
          ))}
        </g>
        {([[75, 0.67], [50, 0.82], [25, 0.91], [0, 1]] as const).map(([y, opacity]) => (
          <use key={y} href={`#${id}sheet`} y={y} opacity={opacity} />
        ))}
        <g transform="matrix(1 .504 -1 .504 0 -54)">
          {Array.from({ length: 36 }, (_, i) => (
            <rect
              key={i}
              x={(i % 6) * 18}
              y={Math.floor(i / 6) * 18}
              rx="2"
              width="15.5"
              height="15.5"
              fill={AMBER.includes(i) ? '#ffd6a1' : i === WHITE ? '#fff' : '#e6e1ff'}
              opacity={AMBER.includes(i) || i === WHITE ? 1 : 0.23 + ((i * 17) % 7) / 16}
            />
          ))}
        </g>
      </g>
    </svg>
  );
}
