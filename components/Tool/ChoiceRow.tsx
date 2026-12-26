import React from 'react';

/** A few choices side by side, one of them chosen. */
export function ChoiceRow<T extends string | number>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (next: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="tk-chipgroup">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className="tk-chip tk-choice chef-pressable"
        >{option.label}</button>
      ))}
    </div>
  );
}
