import { useState } from "react";

import { loadTheme, saveTheme, type ThemeChoice } from "../lib/theme";

const CHOICES: [ThemeChoice, string][] = [
  ["dark", "Dark"],
  ["light", "Light"],
  ["system", "Match my device"],
];

export function ThemeCard() {
  const [choice, setChoice] = useState(loadTheme);

  return (
    <fieldset className="rounded-xl border border-line bg-panel p-5 text-sm">
      <legend className="sr-only">Theme</legend>
      <h2 aria-hidden="true" className="font-semibold">Theme</h2>
      <div className="mt-3 flex flex-wrap gap-4">
        {CHOICES.map(([value, label]) => (
          <label key={value} className="flex cursor-pointer items-center gap-2">
            <input
              type="radio"
              name="theme"
              checked={choice === value}
              onChange={() => {
                setChoice(value);
                saveTheme(value);
              }}
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
