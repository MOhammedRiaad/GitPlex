import { useLongList } from './LongList';

export interface ChoiceItem {
  id: string;
  name: string;
  /** What helps to decide, such as how old it is. */
  detail: string;
}

/** Things to tick, with a button for all of them. */
export function ChoiceList({
  label,
  items,
  chosen,
  onChange,
}: {
  label: string;
  items: readonly ChoiceItem[];
  chosen: readonly string[];
  /** Gets the ticked ones in the order of the list. */
  onChange: (chosen: string[]) => void;
}) {
  const ticked = new Set(chosen);
  const [shown, more] = useLongList(items);
  const all = ticked.size === items.length;
  return (
    <fieldset
      className="file-choice choice-list"
      onKeyDown={(event) => {
        // In a checkbox, Enter would send the form.
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
      }}
    >
      <legend>
        {label} <span className="hint">{ticked.size} of {items.length}</span>
      </legend>
      {items.length > 1 && (
        <button type="button" className="link" onClick={() => onChange(all ? [] : items.map(({ id }) => id))}>
          {all ? 'Choose none' : 'Choose all'}
        </button>
      )}
      <ul className="folder-list" tabIndex={0} aria-label={label}>
        {shown.map(({ id, name, detail }) => (
          <li key={id}>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={ticked.has(id)}
                onChange={(event) => {
                  const yes = event.target.checked;
                  onChange(items.map((item) => item.id).filter((other) => (other === id ? yes : ticked.has(other))));
                }}
              />
              <span className="choice-text">
                <span>{name}</span> <span className="hint">{detail}</span>
              </span>
            </label>
          </li>
        ))}
        {more}
      </ul>
    </fieldset>
  );
}
