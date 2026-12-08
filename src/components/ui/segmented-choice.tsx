"use client";

// Adapted from OpenSourceUI SegmentedToggleButton (MIT, 2026 Bidyut Kundu).
// Controlled native radios retain browser keyboard and form semantics.
import { useId, type CSSProperties } from "react";

export function SegmentedChoice<Value extends string | number>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  labelHidden = false,
}: {
  label: string;
  value: Value;
  options: readonly { value: Value; label: string }[];
  onChange: (value: Value) => void;
  disabled?: boolean;
  labelHidden?: boolean;
}) {
  const name = useId();
  const active = options.findIndex((option) => option.value === value);
  return (
    <fieldset className="oskren-choice" disabled={disabled}>
      <legend className={labelHidden ? "sr-only" : undefined}>{label}</legend>
      <div
        className="oskren-choice-track"
        style={
          {
            "--choice-count": options.length,
            "--choice-active": Math.max(active, 0),
          } as CSSProperties
        }
      >
        {active >= 0 && (
          <span className="oskren-choice-pill" aria-hidden="true" />
        )}
        {options.map((option) => (
          <label className="oskren-choice-option" key={option.value}>
            <input
              type="radio"
              name={name}
              value={String(option.value)}
              checked={option.value === value}
              onChange={() => onChange(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
