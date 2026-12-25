import React from 'react';

/** Lucide's lock with a shackle that moves (index.css, "chef-lock"). Decorative: the status line says what happened. */
export const LockMark: React.FC<{ open: boolean }> = ({ open }) => {
  const id = React.useId();
  return (
    <svg aria-hidden viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="chef-lock" data-open={open ? '' : undefined}>
      {/* The leg that stays in the lock runs behind the body, out of sight. */}
      <clipPath id={id}><path d="M0-4h24v15H0z" /></clipPath>
      <g clipPath={`url(#${id})`}><path className="chef-lock-shackle" d="M7 15V7a5 5 0 0 1 10 0v4" /></g>
      <rect x="3" y="11" width="18" height="11" rx="2" />
    </svg>
  );
};
