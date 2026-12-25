import type { Side } from '../workspace';
import { Icon } from './icons';

/** Which system is the reference and which one is checked against it. */
export const SourceRoute = ({ side }: { side: Side }) => (
  <p className="route">
    <Icon name="database" />
    <span>
      {side.systems.reference} · {side.reference}
    </span>
    <Icon name="arrow" />
    <span className="sr">is compared with</span>
    <span>
      {side.systems.downstream} · {side.downstream}
    </span>
  </p>
);
