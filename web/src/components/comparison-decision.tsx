import { useId, useRef, useState, type FormEvent } from 'react';
import { ApiError, apiGet, apiPost } from '@/api/client';
import { ComparisonActions } from './comparison-actions';
import { Button } from '@/components/ui/button';
import { useResource } from '@/lib/useResource';

type Choice = 'a' | 'b' | 'neither' | 'unclear' | 'undecided';
type Decision = { code: Choice; setup: Choice; rationale: string; revision: number };

export function ComparisonDecision({ refId, profiles }: { refId: string; profiles: [string, string] }) {
  const saved = useResource(() => apiGet<Decision>('/api/decision', { ref: refId }), refId);
  const id = useId();
  const [draft, setDraft] = useState<Decision | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const inFlight = useRef(false);
  const value = draft ?? saved.data;
  const changed = draft && saved.data && (draft.code !== saved.data.code || draft.setup !== saved.data.setup
    || draft.rationale.trim() !== saved.data.rationale);
  const options = [
    { value: 'undecided', label: 'Undecided' },
    { value: 'a', label: 'A · ' + profiles[0] },
    { value: 'b', label: 'B · ' + profiles[1] },
    { value: 'neither', label: 'Neither' },
    { value: 'unclear', label: 'Unclear from the evidence' },
  ];

  function update(patch: Partial<Decision>) {
    if (!value) return;
    setDraft({ ...value, ...patch });
    setMessage('');
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !changed || inFlight.current || conflict) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const decision = await apiPost<Decision>('/api/decision', { ref: refId, ...draft, rationale: draft.rationale.trim() });
      saved.updateData(() => decision);
      setDraft(null);
      setMessage('Choices saved for this comparison.');
    } catch (reason) {
      setConflict(reason instanceof ApiError && reason.code === 'decision-stale');
      setError(reason instanceof Error ? reason.message : 'Couldn’t save choices.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function reload() {
    if (!await saved.reload()) return;
    setDraft(null);
    setConflict(false);
    setError('');
    setMessage('Saved choices loaded.');
  }

  return <section className="flex flex-col gap-2" aria-labelledby={id + '-heading'}>
    <h2 id={id + '-heading'} className="text-heading">Your choices</h2>
    {!value && saved.loading ? <p className="hint" role="status">Reading saved choices…</p> : null}
    {saved.error ? <div className="flex flex-wrap items-center gap-2">
      <p className="hint" role="alert">{saved.error.message}</p>
      <Button variant="ghost-link" onClick={reload}>Retry reading choices</Button>
    </div> : null}
    {value ? <form onSubmit={save} className="flex flex-col gap-2">
      <fieldset disabled={busy || saved.loading || conflict} className="report-sides min-w-0">
        <legend className="sr-only">Choose an implementation and a setup independently</legend>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={id + '-code'} className="field-label">Implementation</label>
          <select id={id + '-code'} className="input w-full min-w-0" value={value.code}
            onChange={event => update({ code: event.target.value as Choice })}>
            {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={id + '-setup'} className="field-label">Setup</label>
          <select id={id + '-setup'} className="input w-full min-w-0" value={value.setup}
            onChange={event => update({ setup: event.target.value as Choice })}>
            {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
      </fieldset>
      <details className="text-ui">
        <summary className="cursor-pointer">Reason for your choices (optional){value.rationale && !changed ? ' · Saved' : ''}</summary>
        <label className="sr-only" htmlFor={id + '-rationale'}>Reason for your choices</label>
        <textarea id={id + '-rationale'} className="input mt-2 w-full" rows={3} maxLength={2000}
          value={value.rationale} onChange={event => update({ rationale: event.target.value })}
          disabled={busy || saved.loading || conflict} />
      </details>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={!changed || saved.loading || conflict}
          busy={busy} busyLabel="Saving choices…">Save choices</Button>
        <p className="hint" role="status">{message}</p>
      </div>
      {error ? <div className="flex flex-wrap items-center gap-2">
        <p className="hint" role="alert">{error}</p>
        {conflict ? <Button variant="ghost-link" onClick={reload} disabled={saved.loading}>Reload saved choices</Button> : null}
      </div> : null}
    </form> : null}
    {value && !changed && !conflict && (['a', 'b'].includes(value.code) || ['a', 'b'].includes(value.setup))
      ? <ComparisonActions key={value.revision} refId={refId}
        code={value.code === 'a' || value.code === 'b' ? value.code : undefined}
        setup={value.setup === 'a' || value.setup === 'b' ? value.setup : undefined} /> : null}
  </section>;
}
