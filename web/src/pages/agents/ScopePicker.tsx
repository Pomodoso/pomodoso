import { AGENT_SCOPES } from './scopes.ts';

export function ScopePicker({ scopes, onChange, disabled }: {
  scopes: string[];
  onChange: (scopes: string[]) => void;
  disabled: boolean;
}) {
  const allSelected = AGENT_SCOPES.every(([scope]) => scopes.includes(scope));
  return <fieldset disabled={disabled} className="space-y-2">
    <legend className="mb-1 font-semibold">Allow this client to:</legend>
    <button type="button" className="pomo-btn mb-2" onClick={() => {
      onChange(allSelected ? [] : AGENT_SCOPES.map(([scope]) => scope));
    }}>{allSelected ? 'Clear all permissions' : 'Select all permissions'}</button>
    {AGENT_SCOPES.map(([scope, label]) => <label key={scope} className="flex gap-2">
      <input type="checkbox" checked={scopes.includes(scope)} onChange={event => {
        onChange(event.target.checked ? [...scopes, scope] : scopes.filter(value => value !== scope));
      }} />{label}
    </label>)}
  </fieldset>;
}
