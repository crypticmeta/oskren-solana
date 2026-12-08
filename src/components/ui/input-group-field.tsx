"use client";

// Adapted from OpenSourceUI InputGroupField (MIT, 2026 Bidyut Kundu).
import { useId, type ComponentPropsWithoutRef } from "react";

export function InputGroupField({
  label,
  hint,
  prefix = "$",
  labelHidden = false,
  id,
  disabled,
  "aria-describedby": describedBy,
  ...props
}: Omit<ComponentPropsWithoutRef<"input">, "type" | "size"> & {
  label: string;
  hint?: string;
  prefix?: string;
  labelHidden?: boolean;
}) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hintId = `${inputId}-hint`;
  const description =
    [describedBy, hint ? hintId : undefined].filter(Boolean).join(" ") ||
    undefined;
  return (
    <div className="oskren-input-field" data-disabled={disabled || undefined}>
      <label htmlFor={inputId} className={labelHidden ? "sr-only" : undefined}>
        {label}
      </label>
      <div className="oskren-input-group">
        <span className="oskren-input-prefix" aria-hidden="true">
          {prefix}
        </span>
        <input
          {...props}
          id={inputId}
          type="text"
          disabled={disabled}
          aria-describedby={description}
        />
      </div>
      {hint && (
        <p className="inspector-helper" id={hintId}>
          {hint}
        </p>
      )}
    </div>
  );
}
