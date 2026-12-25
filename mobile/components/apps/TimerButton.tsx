import { appClockLabel, fieldLabel, recordSortValue, timerFields, type PluginCollection, type PluginField, type PluginRecord } from '@pomodoso/types/plugins';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors } from '@/constants/theme';

// The native counterpart of @pomodoso/ui's TimerButton.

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
  /** The record's title, to tell one row's clock from another's. */
  name?: string | undefined;
}

export function TimerButton({ collection, field, record, timer, readOnly, name, onPress }: Props & { field: PluginField; onPress?: (() => void) | undefined }): React.JSX.Element {
  const on = timer?.running?.recordId === record.id && timer.running.field === field.key;
  const stored = recordSortValue(collection, record, field.key);
  const minutes = typeof stored === 'number' && Number.isFinite(stored) ? stored : 0;
  // Read only nothing starts, but a clock left running can still be stopped.
  const off = !timer || (readOnly && !on);
  return (
    <Pressable
      disabled={off}
      onPress={() => {
        onPress?.();
        timer?.toggle(record.id, field.key);
      }}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={`${on ? 'Stop' : 'Start'} the clock: ${fieldLabel(field)}${name ? `, ${name}` : ''}`}
      // Whole minutes, so VoiceOver isn't given something new every second.
      accessibilityValue={{ text: `${Math.floor(minutes + (on ? timer!.seconds / 60 : 0))} minutes` }}
      style={[s.button, on && s.on, off && { opacity: 0.5 }]}
    >
      <Text style={[s.text, on && { color: colors.accent }]}>
        {on ? '⏸' : '▶'} {appClockLabel(stored, on ? timer!.seconds : null)}
      </Text>
    </Pressable>
  );
}

/** A record's clocks, one per `timer` field; nothing when it has none. */
export function RecordClocks(props: Props): React.JSX.Element | null {
  const fields = timerFields(props.collection);
  if (fields.length === 0) return null;
  return (
    <View style={s.row}>
      {fields.map(f => <TimerButton key={f.key} {...props} field={f} />)}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  button: { alignSelf: 'flex-start', paddingHorizontal: 9, paddingVertical: 4, borderRadius: 99, borderWidth: 1, borderColor: colors.border },
  on: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  text: { fontSize: 12, color: colors.textSecondary, fontVariant: ['tabular-nums'] },
});
