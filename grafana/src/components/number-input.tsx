import React, { memo, useRef, useState } from 'react';
import { Input } from '@grafana/ui';

export type NumberInputProps = {
  id?: string;
  value: number | undefined;
  min?: number;
  max?: number;
  step?: number;
  width?: number;
  placeholder?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  prefix?: React.ReactNode;
  suffix?: React.ReactNode;
  'aria-label'?: string;
  /** A draft this rejects reverts; any finite number passes by default. */
  valid?: (value: number) => boolean;
  onChange: (value: number) => void;
  /** Given, an emptied input clears the setting instead of reverting: its empty means "auto". */
  onClear?: () => void;
};

/**
 * Number input that commits via `onChange` only on blur or Enter — never per keystroke,
 * so callers can fire expensive work (queries, etc.) from `onChange` safely. Out-of-range
 * values are clamped to `[min, max]` on commit; non-finite or invalid drafts revert, and so does
 * an empty one unless `onClear` makes it a clear.
 */
export const NumberInput = memo(function NumberInput({
  id,
  value,
  min,
  max,
  step,
  width,
  placeholder,
  autoFocus,
  disabled,
  prefix,
  suffix,
  valid,
  onChange,
  onClear,
  'aria-label': ariaLabel,
}: NumberInputProps) {
  const text = value != null ? String(value) : '';
  const [draft, setDraft] = useState(text);
  const committedValue = useRef(text);
  if (text !== committedValue.current) {
    committedValue.current = text;
    setDraft(text);
  }

  const commit = () => {
    if (draft === '') {
      if (onClear && value != null) {
        onClear();
      } else {
        setDraft(text);
      }
      return;
    }
    const n = Number(draft);
    const clamped = Math.min(Math.max(n, min ?? -Infinity), max ?? Infinity);
    if (!Number.isFinite(n) || (valid && !valid(clamped))) {
      setDraft(text);
      return;
    }
    if (clamped !== value) {
      onChange(clamped);
    }
    if (String(clamped) !== draft) {
      setDraft(String(clamped));
    }
  };

  return (
    <Input
      id={id}
      type="number"
      value={draft}
      min={min}
      max={max}
      step={step}
      width={width}
      placeholder={placeholder}
      autoFocus={autoFocus}
      disabled={disabled}
      prefix={prefix}
      suffix={suffix}
      aria-label={ariaLabel}
      onChange={(e) => setDraft(e.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commit();
        }
      }}
    />
  );
});
