import type { KeyboardEvent, MouseEvent } from 'react';

import { appClockLabel, fieldLabel, recordSortValue, timerFields, type PluginCollection, type PluginField, type PluginRecord } from '@pomodoso/types/plugins';

/** The device's app clock, as a client runs it: one record's field at a time. */
export interface PluginTimer {
  running: { recordId: string; field: string } | null;
  /** Seconds run and not yet added to the field. */
  seconds: number;
  /** Starts the clock on this field (stopping any other), or stops it. */
  toggle(recordId: string, field: string): void;
}

interface Props {
  collection: PluginCollection;
  record: PluginRecord;
  timer: PluginTimer | undefined;
  readOnly: boolean;
}

/**
 * ▶/⏸ with the time on a record's `timer` field. A span, not a button: it
 * sits inside board cards, which are buttons themselves.
 */
export function TimerButton({ collection, field, record, timer, readOnly, onPress }: Props & { field: PluginField; onPress?: (() => void) | undefined }) {
  const on = timer?.running?.recordId === record.id && timer.running.field === field.key;
  // Read only nothing starts, but a clock left running can still be stopped.
  const off = !timer || (readOnly && !on);
  const label = appClockLabel(recordSortValue(collection, record, field.key), on ? timer!.seconds : null);
  const name = `${on ? 'Stop' : 'Start'} the clock: ${fieldLabel(field)}`;
  const press = (e: MouseEvent | KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (off) return;
    onPress?.();
    timer.toggle(record.id, field.key);
  };
  return (
    <span
      role="button"
      tabIndex={off ? -1 : 0}
      aria-label={name}
      aria-disabled={off}
      aria-pressed={on}
      title={name}
      onClick={press}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') press(e);
      }}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0, padding: '2px 7px', fontSize: 11, fontVariantNumeric: 'tabular-nums', borderRadius: 99, border: `1px solid ${on ? 'var(--color-accent)' : 'var(--color-border)'}`, color: on ? 'var(--color-accent)' : 'var(--color-text-muted)', cursor: off ? 'default' : 'pointer', opacity: off ? 0.5 : 1 }}
    >
      <span aria-hidden>{on ? '⏸' : '▶'}</span>
      {label}
    </span>
  );
}

/** A record's clocks, one per `timer` field; nothing when it has none. */
export function RecordClocks(props: Props) {
  const fields = timerFields(props.collection);
  if (fields.length === 0) return null;
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4, flexShrink: 0 }}>
      {fields.map((f) => <TimerButton key={f.key} {...props} field={f} />)}
    </span>
  );
}
