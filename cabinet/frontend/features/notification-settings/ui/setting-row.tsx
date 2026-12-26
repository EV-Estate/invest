"use client";

import { Switch } from "@evinvest/uikit";
import { type ReactNode, useId } from "react";

interface SettingRowProps {
  label: string;
  /** For a switch whose visible label needs its neighbour to make sense. */
  name?: string;
  note?: ReactNode;
  on: boolean;
  locked?: boolean;
  onChange: (on: boolean) => void;
}

/** A switch with its label and what the reader should know about it. */
export function SettingRow({ label, name, note, on, locked = false, onChange }: SettingRowProps) {
  const id = useId();
  return (
    <div className="flex min-w-0 items-start justify-between gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <label htmlFor={id} className="text-sm font-medium text-ink wrap-anywhere">
          {label}
        </label>
        {note && (
          <div id={`${id}-note`} className="text-xs leading-snug text-ink-soft wrap-anywhere">
            {note}
          </div>
        )}
      </div>
      <Switch id={id} checked={on} disabled={locked} onCheckedChange={onChange} aria-label={name} aria-describedby={note ? `${id}-note` : undefined} />
    </div>
  );
}
