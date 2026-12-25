import React, { useState } from 'react';
import { lessMotion } from '../../lib/motion';

/** One number. Its text is always the new value, whole; the digits that move are drawn over it by CSS, so nothing that reads the page hears a change twice. */
const Figure: React.FC<{ value: string }> = ({ value }) => {
  const [now, setNow] = useState<{ value: string; from: string | null; turn: number }>({ value, from: null, turn: 0 });
  if (now.value !== value) setNow({ value, from: lessMotion() ? null : now.value, turn: now.turn + 1 });
  const { from, turn } = now;
  const digits = [...value];
  const old = [...(from ?? '')];
  const grows = digits.length === old.length ? value > (from ?? '') : digits.length > old.length;
  return (
    <span className="chef-figure" data-rolling={from === null ? undefined : grows ? 'up' : 'down'}>
      {value}
      {from !== null && (
        <span key={turn} aria-hidden className="chef-figure-roll" onAnimationEnd={() => setNow((last) => (last.turn === turn ? { ...last, from: null } : last))}>
          {digits.map((digit, at) => {
            const was = old[at - digits.length + old.length] ?? '';
            return <span key={at} data-to={digit} data-from={was === digit ? undefined : was} />;
          })}
        </span>
      )}
    </span>
  );
};

/**
 * A line whose numbers roll to their new value, digit by digit: up when they grow, down when they
 * shrink. When the words around them change too, the line simply takes the place.
 */
export const Rolling: React.FC<{ children: string }> = ({ children: text }) => {
  const words = text.replace(/\p{Nd}+/gu, '#');
  return <>{text.split(/(\p{Nd}+)/u).map((part, index) => (index % 2 ? <Figure key={`${words} ${index}`} value={part} /> : part))}</>;
};
