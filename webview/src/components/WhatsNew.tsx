import { useMemo, useRef, useState } from 'react';
import { notesText } from '../../../src/shared/releaseNotes';
import type { Ref, ReleaseNotes } from '../../../src/shared/types';
import { plural } from '../lib/format';
import { useClient } from '../lib/host';
import { useLoaded } from '../lib/useLoaded';
import { Icon } from './Icon';

/** The commits of a version as a text to copy, for example for a release on GitHub. */
export function WhatsNew({ left, right, refs, open: start }: { left: string; right: string; refs: readonly Ref[]; open: boolean }) {
  const [open, setOpen] = useState(start);
  return (
    <details open={start} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <h2 className="summary-title">Release notes</h2>
      </summary>
      {open && <Notes left={left} right={right} refs={refs} />}
    </details>
  );
}

function Notes({ left, right, refs }: { left: string; right: string; refs: readonly Ref[] }) {
  const client = useClient();
  const tips = useMemo(() => JSON.stringify(refs.map((ref) => [ref.fullName, ref.oid])), [refs]);
  const { value, error } = useLoaded<ReleaseNotes>(() => client.request('getReleaseNotes', { left, right }), left, right, tips);
  const [markdown, setMarkdown] = useState(true);
  const [names, setNames] = useState(false);
  if (error) return <p role="alert" className="hint">{error}</p>;
  if (!value) return <p role="status" className="hint">Collecting the changes…</p>;
  if (value.groups.length === 0) {
    return <p className="hint">{value.takenBack > 0 ? 'Every change was taken back again, so there’s nothing to list.' : 'There’s nothing to list. Merges and copies of older changes don’t count.'}</p>;
  }
  const text = notesText(value, { markdown, names });
  return (
    <div className="notes">
      <p className="hint">Made from the first line of each commit. Change the text as you like, then copy it.</p>
      <div className="button-row">
        <label className="checkbox">
          <input type="checkbox" checked={markdown} onChange={(event) => setMarkdown(event.target.checked)} />
          Headings for GitHub and GitLab (Markdown)
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={names} onChange={(event) => setNames(event.target.checked)} />
          Name the people who did it
        </label>
      </div>
      <Text key={text} text={text} />
      {value.takenBack > 0 && <p className="hint">Leaves out {plural(value.takenBack, 'commit')} that cancel each other out.</p>}
      {value.more && <p className="hint">Only has the newest 1,000 commits.</p>}
    </div>
  );
}

/** Starts over with the key when the text changes. */
function Text({ text }: { text: string }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async () => {
    const { current } = field;
    try {
      await navigator.clipboard.writeText(current!.value);
      setCopied('Copied.');
    } catch {
      current!.focus();
      current!.select();
      setCopied('The text is selected now. Copy it with your keyboard.');
    }
  };
  return (
    <>
      <textarea ref={field} className="notes-text" aria-label="Release notes" rows={Math.min(20, text.split('\n').length + 1)} defaultValue={text} onChange={() => setCopied(null)} />
      <div className="button-row">
        <button type="button" className="secondary" onClick={() => void copy()}>
          <Icon name="code:copy" />
          Copy
        </button>
        <span className="hint" role="status">
          {copied}
        </span>
      </div>
    </>
  );
}
