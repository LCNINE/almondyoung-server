import type { HeldChoice, HeldChoices } from '../lib/save-plan';
import type { ChangedOption } from '../model/editor-diff';

const SIDES = [
  { choice: 'current', name: '지금 값', field: 'before' },
  { choice: 'mine', name: '내가 고른 값', field: 'after' },
] as const;

export function ChangedOptions({
  options,
  choices,
  disabled,
  onChoose,
}: {
  options: ChangedOption[];
  choices: HeldChoices;
  disabled: boolean;
  onChoose: (key: string, choice: HeldChoice) => void;
}) {
  return (
    <ul
      aria-label="적용하지 못한 값"
      className="flex max-h-[45vh] flex-col divide-y overflow-y-auto rounded-md border"
    >
      {options.map(({ key, label, values }) => (
        <li key={key} className="px-3 py-2 text-sm break-words">
          <fieldset disabled={disabled} className="flex flex-col gap-2">
            <legend className="mb-1 font-medium">{label}</legend>
            {SIDES.map(({ choice, name, field }) => (
              <label key={choice} className="flex items-start gap-2">
                <input
                  type="radio"
                  name={`held-${key}`}
                  className="mt-0.5 size-4 shrink-0 accent-[#1c84c6]"
                  checked={choices.get(key) === choice}
                  onChange={() => onChoose(key, choice)}
                />
                <span className="min-w-0">
                  {name}
                  {values.map((value) => (
                    <span key={value.label} className="block text-gray-700">
                      {value.label}: {value[field]}
                    </span>
                  ))}
                </span>
              </label>
            ))}
          </fieldset>
        </li>
      ))}
    </ul>
  );
}
