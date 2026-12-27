import { useId, useState } from 'react';
import { identityProblem } from '../../../src/shared/people';
import type { Person } from '../../../src/shared/types';
import { useClient } from '../lib/host';
import { useLoaded } from '../lib/useLoaded';
import { Icon, IconButton } from './Icon';

const OTHER = 'other';

/** People to name in the commit besides its author, for when you worked on it together. */
export function CoAuthors({ chosen, disabled, onChange }: { chosen: readonly Person[]; disabled: boolean; onChange: (people: Person[]) => void }) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      {chosen.length > 0 && (
        <ul className="co-authors" aria-label="Co-authors">
          {chosen.map(({ name, email }) => (
            <li key={email} title={email}>
              <Icon name="code:account" />
              <span className="row-name">{name}</span>
              <IconButton icon="code:close" label={`Leave out ${name}`} disabled={disabled} onClick={() => onChange(chosen.filter((person) => person.email !== email))} />
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <AddPerson
          chosen={chosen}
          onAdd={(person) => {
            onChange([...chosen, person]);
            setAdding(false);
          }}
          onCancel={() => setAdding(false)}
        />
      ) : (
        <button type="button" className="link" disabled={disabled} title="Names someone else in the commit too" onClick={() => setAdding(true)}>
          <Icon name="code:person-add" />
          Add a co-author
        </button>
      )}
    </>
  );
}

function AddPerson({ chosen, onAdd, onCancel }: { chosen: readonly Person[]; onAdd: (person: Person) => void; onCancel: () => void }) {
  const client = useClient();
  const [whoId, nameId, emailId] = [useId(), useId(), useId()];
  const { value, error } = useLoaded<Person[]>(() => client.request('getPeople', {}));
  const [picked, setPicked] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  if (!value && !error) return <p role="status" className="hint">Looking for people…</p>;
  const taken = new Set(chosen.map((person) => person.email.toLowerCase()));
  const people = (value ?? []).filter((person) => !taken.has(person.email.toLowerCase()));
  const isOther = people.length === 0 || picked === OTHER;
  const person = isOther ? { name: name.trim(), email: email.trim() } : picked === '' ? undefined : people[Number(picked)];
  const isKnown = person !== undefined && taken.has(person.email.toLowerCase());
  const problem = !person || !person.name || !person.email ? null : isKnown ? 'This person is already in the list.' : identityProblem(person.name, person.email);
  const ready = person !== undefined && person.name !== '' && person.email !== '' && problem === null;
  return (
    <form
      className="co-author-form"
      aria-label="Add a co-author"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onAdd(person);
      }}
    >
      {people.length > 0 && (
        <div className="field">
          <label htmlFor={whoId}>Who worked on this with you?</label>
          <select id={whoId} value={picked} autoFocus onChange={(event) => setPicked(event.target.value)}>
            <option value="">Choose a person</option>
            {people.map(({ name: known, email: address }, index) => (
              <option key={address} value={index}>
                {`${known} (${address})`}
              </option>
            ))}
            <option value={OTHER}>Someone else</option>
          </select>
        </div>
      )}
      {isOther && (
        <>
          <div className="field">
            <label htmlFor={nameId}>Name</label>
            <input id={nameId} type="text" value={name} autoFocus autoComplete="off" onChange={(event) => setName(event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor={emailId}>Email</label>
            <input id={emailId} type="text" inputMode="email" value={email} autoComplete="off" spellCheck={false} onChange={(event) => setEmail(event.target.value)} />
          </div>
          <p className="hint">Use the address they have on GitHub or GitLab, so that it shows their picture.</p>
        </>
      )}
      <p role="status" className="hint">
        {problem}
      </p>
      <div className="button-row">
        <button type="submit" className="secondary" disabled={!ready}>
          Add
        </button>
        <button type="button" className="link" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
