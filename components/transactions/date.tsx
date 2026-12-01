"use client";

import { DateRangeChip } from "./date-range-chip";

interface DatePickerProps {
  date: Date | undefined;
  onDateChange: (date: Date | undefined) => void;
  placeholder?: string;
}

/**
 * Single-date picker used by the Transactions filters panel.
 *
 * Thin wrapper around {@link DateRangeChip} that exposes the same props as
 * the original standalone implementation. The Popover is uncontrolled (the
 * chip manages its own open/close state internally) because this consumer does
 * not need to close the picker programmatically on selection.
 *
 * Renamed from `Date` to `DatePicker` so it no longer shadows the global
 * `Date` constructor. The `Date` export is kept as a deprecated alias for one
 * release for compatibility.
 */
export function DatePicker({ date, onDateChange, placeholder = "Pick a date" }: DatePickerProps) {
  return (
    <DateRangeChip
      date={date}
      onDateChange={onDateChange}
      placeholder={placeholder}
    />
  );
}

/**
 * @deprecated Use `DatePicker` instead. Retained for one release.
 */
export { DatePicker as Date };
