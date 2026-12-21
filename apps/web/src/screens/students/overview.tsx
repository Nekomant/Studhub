import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { action, money, type Student } from "./model.ts";

function Clock({ zone }: { zone: string }) {
  const [now, set] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => set(new Date()), 10000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span>
      {zone} · {now.toLocaleTimeString("ru-RU", { timeZone: zone, hour: "2-digit", minute: "2-digit" })}
    </span>
  );
}
export function Overview({ student: s, online }: { student: Student; online: boolean }) {
  const policy = s.effectiveCancellationPolicy;
  const details = [
    ["Телефон", s.phone],
    ["WhatsApp", s.whatsappPhone],
    ["Telegram", s.telegramUsername],
    ["Место встречи", s.meetingPlace],
    ["Экзамен", s.exam],
    ["Дата экзамена", s.examDeadline?.split("-").reverse().join(".")],
    ["О себе", s.about],
  ];
  return (
    <article className="grid min-w-0 content-start gap-5 rounded-xl border border-line bg-surface p-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="small text-ink-muted">Обзор {s.level && " · " + s.level}</p>
          <h2 className="title-xl">{s.name}</h2>
          {s.status === "archived" && <p className="text-plum-ink">В архиве</p>}
        </div>
        {online && (
          <Link className={action} to="/students/$id/edit" params={{ id: s.id }}>
            Изменить
          </Link>
        )}
      </header>
      <div className="grid gap-2 rounded-lg bg-sunken p-4">
        <strong>{money(s.price)}</strong>
        <p>
          Местное время · <Clock zone={s.timezone} />
        </p>
        <p>Политика отмены · {s.cancellationPolicy ? "Своя" : "Как в кабинете"}</p>
        <p className="small">
          Поздняя отмена за {policy.lateCancelWindowHours} ч · {policy.lateCancelChargePct}%. Неявка ·{" "}
          {policy.noShowChargePct}%
        </p>
      </div>
      <dl className="grid gap-3">
        {details.map(
          ([key, value]) =>
            value && (
              <div key={key}>
                <dt className="small text-ink-muted">{key}</dt>
                <dd className="whitespace-pre-wrap">{value}</dd>
              </div>
            ),
        )}
      </dl>
      <section>
        <h3 className="title-m">Цели</h3>
        {s.goals.length ? (
          <ol>
            {s.goals.map((g) => (
              <li key={g.id} className="mt-2 whitespace-pre-wrap">
                {g.text} <span className="small text-ink-muted">{g.doneAt ? "Выполнена" : "В работе"}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p>Целей нет</p>
        )}
      </section>
    </article>
  );
}
