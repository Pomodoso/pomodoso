import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type React from 'react';

// The habit form's unit picker. A native <select> in the popup opens as an OS
// menu that ignores the popup's look, can't be searched, and had to fake a
// "Custom…" entry that then asked for the unit in a second field. This one
// groups the choices, says what each does, filters as you type, and turns
// what you typed into a custom unit in the same step.

export type UnitMode = 'none' | 'preset' | 'time' | 'timer' | 'custom';

interface UnitOption {
  key: string;
  mode: UnitMode;
  unit: string;
  label: string;
  hint: string;
  icon: string;
  group: string;
}

const PRESETS: { unit: string; icon: string; hint: string }[] = [
  { unit: 'ml', icon: '💧', hint: 'Water, drinks' },
  { unit: 'glasses', icon: '🥛', hint: 'Water, drinks' },
  { unit: 'pages', icon: '📖', hint: 'Reading' },
  { unit: 'min', icon: '🕒', hint: 'Minutes, as a number' },
  { unit: 'km', icon: '🏃', hint: 'Running, cycling' },
  { unit: 'steps', icon: '👣', hint: 'Walking' },
  { unit: 'reps', icon: '💪', hint: 'Exercise' },
  { unit: 'cal', icon: '🔥', hint: 'Calories' },
];

export const PRESET_UNIT_NAMES = PRESETS.map(p => p.unit);

const BASE_OPTIONS: UnitOption[] = [
  { key: 'none', mode: 'none', unit: '', label: 'Just a count', hint: '1, 2, 3… no unit', icon: '#', group: 'Count' },
  { key: 'time', mode: 'time', unit: '', label: 'Time', hint: 'min:sec, with + and − steps', icon: '⏱', group: 'Time' },
  { key: 'timer', mode: 'timer', unit: '', label: 'Timer', hint: 'A clock you start with ▶', icon: '▶', group: 'Time' },
  ...PRESETS.map(p => ({ key: `preset:${p.unit}`, mode: 'preset' as const, unit: p.unit, label: p.unit, hint: p.hint, icon: p.icon, group: 'Units' })),
];

function matches(o: UnitOption, q: string): boolean {
  return `${o.label} ${o.hint} ${o.group}`.toLowerCase().includes(q);
}

export function UnitPicker({ mode, unit, onChange }: {
  mode: UnitMode;
  unit: string;
  onChange: (mode: UnitMode, unit: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const optionId = (i: number) => `${listId}-opt-${i}`;

  // A custom unit already chosen is listed with the rest, so it can be picked
  // again after trying another.
  const custom = mode === 'custom' && unit.trim() && !PRESET_UNIT_NAMES.includes(unit.trim())
    ? { key: `custom:${unit}`, mode: 'custom' as const, unit: unit.trim(), label: unit.trim(), hint: 'Your unit', icon: '✎', group: 'Units' }
    : null;

  const options = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = custom ? [...BASE_OPTIONS, custom] : BASE_OPTIONS;
    const found = q ? all.filter(o => matches(o, q)) : all;
    // Whatever was typed can be the unit itself, unless it already is one.
    const typed = query.trim();
    if (typed && !all.some(o => o.mode !== 'none' && o.label.toLowerCase() === typed.toLowerCase())) {
      found.push({ key: `new:${typed}`, mode: 'custom', unit: typed, label: `Use “${typed}”`, hint: 'As a custom unit', icon: '+', group: 'Custom' });
    }
    return found;
  }, [query, custom]);

  const selectedKey = mode === 'none' ? 'none'
    : mode === 'time' ? 'time'
      : mode === 'timer' ? 'timer'
        : mode === 'preset' ? `preset:${unit}`
          : `custom:${unit.trim()}`;
  const selected = [...BASE_OPTIONS, ...(custom ? [custom] : [])].find(o => o.key === selectedKey) ?? BASE_OPTIONS[0]!;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  useEffect(() => { setActive(0); }, [query]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const choose = (o: UnitOption) => {
    // Picking what's already chosen changes nothing; reporting it would make
    // the form reset what depends on the unit (its amount per step).
    if (o.key !== selectedKey) onChange(o.mode, o.unit);
    setOpen(false);
    setQuery('');
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(i => Math.min(options.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(i => Math.max(0, i - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); const o = options[active]; if (o) choose(o); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); setQuery(''); }
  };

  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        style={{
          width: '100%', display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', textAlign: 'left',
          padding: '6px 10px', fontFamily: 'inherit',
          background: 'var(--color-surface)', color: 'var(--color-text)',
          border: `1px solid ${open ? 'var(--color-accent)' : 'var(--color-border)'}`,
          borderRadius: 'var(--radius-md)',
          boxShadow: open ? '0 0 0 3px var(--color-accent-soft)' : 'none',
        }}
      >
        <OptionIcon icon={selected.icon} />
        <span style={{ fontSize: 13, fontWeight: 500 }}>{selected.label}</span>
        <span style={{ fontSize: 11, color: 'var(--color-text-faint)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {selected.hint}
        </span>
        <span style={{ fontSize: 10, color: 'var(--color-text-faint)', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 120ms' }}>▾</span>
      </button>

      {open && (
        <div
          style={{
            position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 40,
            background: 'var(--color-bg)', border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-md)', boxShadow: '0 8px 24px rgba(0,0,0,0.14)', overflow: 'hidden',
          }}
        >
          <div style={{ padding: 6, borderBottom: '1px solid var(--color-border)' }}>
            <input
              autoFocus
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={options[active] ? optionId(active) : undefined}
              aria-label="Search units"
              value={query}
              onChange={e => setQuery(e.target.value)}
              // The only key handler: the list itself has none, so each key
              // moves the highlight once.
              onKeyDown={onKeyDown}
              placeholder="Search, or type your own unit…"
              style={{
                width: '100%', boxSizing: 'border-box', padding: '6px 8px', fontSize: 12, fontFamily: 'inherit',
                background: 'var(--color-surface)', color: 'var(--color-text)', outline: 'none',
                border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)',
              }}
            />
          </div>
          <div ref={listRef} id={listId} role="listbox" aria-label="Units" style={{ maxHeight: 248, overflowY: 'auto', padding: '4px 0' }}>
            {options.length === 0 && (
              <div style={{ padding: '8px 12px', fontSize: 12, color: 'var(--color-text-faint)' }}>Nothing matches.</div>
            )}
            {options.map((o, i) => {
              const header = i === 0 || options[i - 1]!.group !== o.group;
              const isSelected = o.key === selectedKey;
              const isActive = i === active;
              return (
                <div key={o.key}>
                  {header && (
                    <div role="presentation" style={{ padding: '6px 12px 2px', fontSize: 9, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--color-text-faint)' }}>
                      {o.group}
                    </div>
                  )}
                  <div
                    role="option"
                    id={optionId(i)}
                    aria-selected={isSelected}
                    data-index={i}
                    onMouseEnter={() => setActive(i)}
                    onMouseDown={e => { e.preventDefault(); choose(o); }}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 8, margin: '0 4px', padding: '6px 8px',
                      borderRadius: 'var(--radius-sm)', cursor: 'pointer',
                      background: isActive ? 'var(--color-accent-soft)' : 'transparent',
                    }}
                  >
                    <OptionIcon icon={o.icon} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12.5, fontWeight: isSelected ? 600 : 500, color: isActive || isSelected ? 'var(--color-text)' : 'var(--color-text)' }}>{o.label}</div>
                      <div style={{ fontSize: 10.5, color: 'var(--color-text-faint)' }}>{o.hint}</div>
                    </div>
                    {isSelected && <span style={{ fontSize: 12, color: 'var(--color-accent)', fontWeight: 700 }}>✓</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function OptionIcon({ icon }: { icon: string }) {
  return (
    <span style={{
      width: 24, height: 24, flexShrink: 0, borderRadius: 6,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'var(--color-surface)', border: '1px solid var(--color-border)',
      fontSize: 12, color: 'var(--color-text-muted)', fontWeight: 700,
    }}>
      {icon}
    </span>
  );
}
