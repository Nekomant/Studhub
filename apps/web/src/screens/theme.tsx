import { useState } from "react";

const key = "studhub.theme";
const system = window.matchMedia("(prefers-color-scheme: dark)");
function apply() {
  const theme = localStorage.getItem(key);
  const dark = theme === "dark" || (!theme && system.matches);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.classList.toggle("light", !dark);
}
export function startTheme() {
  apply();
  system.addEventListener("change", apply);
}
export function Appearance() {
  const [value, setValue] = useState(() => localStorage.getItem(key) ?? "system");
  return (
    <fieldset className="mt-6 grid gap-1 border-t border-line pt-3">
      <legend className="body-strong">Оформление</legend>
      {Object.entries({ system: "Как в системе", light: "Светлая", dark: "Тёмная" }).map(([id, label]) => (
        <label key={id} className="flex min-h-11 items-center gap-3">
          <input
            className="size-5 accent-plum"
            name="theme"
            type="radio"
            checked={id === value}
            onChange={() => {
              if (id === "system") localStorage.removeItem(key);
              else localStorage.setItem(key, id);
              setValue(id);
              apply();
            }}
          />
          {label}
        </label>
      ))}
    </fieldset>
  );
}
