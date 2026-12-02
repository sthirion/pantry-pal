import type { ReactNode } from 'react';

interface ChoiceOptionProps {
  readonly name: string;
  readonly value: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly describedBy?: string;
  readonly onSelect: () => void;
  readonly children: ReactNode;
}

/** One option of a radio group, with a label large enough to tap. */
export function ChoiceOption({
  name,
  value,
  checked,
  disabled,
  describedBy,
  onSelect,
  children,
}: ChoiceOptionProps) {
  return (
    <label className="choice">
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        aria-describedby={describedBy}
        onChange={onSelect}
      />
      <span>{children}</span>
    </label>
  );
}
