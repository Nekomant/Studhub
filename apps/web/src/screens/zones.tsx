import { type InputHTMLAttributes, useState } from "react";

const cities: Record<string, string> = {
  Moscow: "Москва",
  Samara: "Самара",
  Yekaterinburg: "Екатеринбург",
  Kaliningrad: "Калининград",
  Volgograd: "Волгоград",
  Saratov: "Саратов",
  Astrakhan: "Астрахань",
  Ulyanovsk: "Ульяновск",
  Kirov: "Киров",
  Omsk: "Омск",
  Novosibirsk: "Новосибирск",
  Krasnoyarsk: "Красноярск",
  Barnaul: "Барнаул",
  Tomsk: "Томск",
  Novokuznetsk: "Новокузнецк",
  Irkutsk: "Иркутск",
  Yakutsk: "Якутск",
  Chita: "Чита",
  Khandyga: "Хандыга",
  Vladivostok: "Владивосток",
  Ust_Nera: "Усть-Нера",
  Magadan: "Магадан",
  Sakhalin: "Сахалин",
  Srednekolymsk: "Среднеколымск",
  Kamchatka: "Петропавловск-Камчатский",
  Anadyr: "Анадырь",
  Almaty: "Алматы",
  Minsk: "Минск",
  Tashkent: "Ташкент",
  Tbilisi: "Тбилиси",
  Yerevan: "Ереван",
  New_York: "Нью-Йорк",
  London: "Лондон",
  Berlin: "Берлин",
  Paris: "Париж",
  Tokyo: "Токио",
  Dubai: "Дубай",
};
const zones = Array.from(
  new Set(["UTC", ...Intl.supportedValuesOf("timeZone"), Intl.DateTimeFormat().resolvedOptions().timeZone]),
).map((id) => {
  const city = cities[id.split("/").at(-1) ?? ""];
  return { id, label: city ? `${city} · ${id}` : id };
});
export function validZone(value: string) {
  try {
    new Intl.DateTimeFormat("ru", { timeZone: value });
    return !/^[+-]/.test(value);
  } catch {
    return false;
  }
}
export function ZoneField({
  input,
  value,
  change,
}: {
  input: InputHTMLAttributes<HTMLInputElement>;
  value: string;
  change: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const query = validZone(value) ? "" : value.toLowerCase().replaceAll(" ", "_");
  const matches = zones.filter(({ label }) => label.toLowerCase().includes(query));
  return (
    <>
      <label htmlFor="timezone">Часовой пояс *</label>
      <input
        {...input}
        autoComplete="off"
        placeholder="Поиск по городу"
        value={value}
        onFocus={(event) => {
          event.target.select();
          setOpen(true);
        }}
        onChange={(e) => {
          change(e.target.value);
          setOpen(true);
        }}
        onBlur={(e) => {
          setOpen(false);
          input.onBlur?.(e);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
          if (open && e.key === "Enter" && query && matches[0]) {
            e.preventDefault();
            change(matches[0].id);
            setOpen(false);
          }
        }}
      />
      {open && (
        <div role="listbox" aria-label="Города" className="mt-1 max-h-48 overflow-y-auto rounded-md border border-line">
          {matches.map(({ id, label }) => (
            <button
              type="button"
              role="option"
              aria-selected={id === value}
              key={id}
              className="block min-h-11 w-full cursor-pointer px-3 text-left hover:bg-plum-soft"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                change(id);
                setOpen(false);
              }}
            >
              {label}
            </button>
          ))}
          {!matches.length && <p className="p-3">Город не найден</p>}
        </div>
      )}
    </>
  );
}
