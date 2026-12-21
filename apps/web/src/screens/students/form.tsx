import { useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { account, api } from "../../api.ts";
import { UnsavedChanges, type Workspace } from "../settings-form.tsx";
import { ZoneField } from "../zones.tsx";
import {
  action,
  collection,
  limit,
  minor,
  optional,
  policyKeys,
  profile,
  type Row,
  resource,
  rules,
  type Student,
  validate,
} from "./model.ts";

type Fields = Record<string, string>;
type Props = {
  wid: string;
  timezone: string;
  online: boolean;
  student?: Student;
  workspace?: Workspace;
  saved: (student: Student) => void;
};
function initial({ student, timezone, workspace }: Props) {
  const fields: Fields = {
    name: student?.name ?? "",
    timezone: student?.timezone ?? timezone,
    level: student?.level ?? "",
  };
  for (const key of optional) fields[key] = student?.[key] ?? "";
  if (!student) {
    fields["price.amountMinor"] = "";
    fields["price.currency"] = workspace?.defaultCurrency ?? "RUB";
  }
  for (const part of policyKeys)
    fields["cancellationPolicy." + part] = String(
      student?.effectiveCancellationPolicy[part] ?? workspace?.[part] ?? "",
    );
  return fields;
}
const labels = {
  telegramUsername: "Telegram",
  phone: "Телефон",
  whatsappPhone: "WhatsApp",
  meetingPlace: "Место встречи",
  exam: "Название экзамена",
  examDeadline: "Дата экзамена (ГГГГ-ММ-ДД)",
  about: "О себе",
};
const control =
  "block mt-1 w-full min-h-11 rounded-lg bg-surface px-3 py-2 border border-line-strong aria-invalid:border-danger focus:outline-plum";
type Review = "loading" | "error" | Row[];
export function StudentForm(props: Props) {
  const { wid, student, workspace, online, saved } = props;
  const [fields, setFields] = useState(() => initial(props));
  const [custom, setCustom] = useState(!!student?.cancellationPolicy);
  const [expanded, expand] = useState(!!student);
  const [errors, setErrors] = useState<Fields>({});
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(false);
  const [review, setReview] = useState<Review>();
  // Уже отправленную запись отменить нельзя. Дожидаемся результата и сверки.
  const pending = busy || review === "loading";
  useBlocker({ shouldBlockFn: () => true, disabled: !pending });
  const [confirmed, confirm] = useState(false);
  const [done, finish] = useState<Student>();
  const [touched, touch] = useState(false);
  const cache = useQueryClient();
  const reviewed = useRef<Row[] | undefined>(undefined);
  const [session] = useState(() => account.session.get());
  const form = useRef<HTMLFormElement>(null);
  const [goalIds, setGoalIds] = useState<string[]>([]);
  const goals = Object.keys(fields)
    .filter((k) => k.startsWith("goals."))
    .map((k) => fields[k] ?? "");
  const update = profile(fields, custom, student);
  const dirty = student ? !!Object.keys(update).length : touched;
  const full = workspace?.plan === "free" && Array.isArray(review) && review.length >= 5;
  const disabled =
    !online || busy || !!done || !!(student && !dirty) || !!(review && (!Array.isArray(review) || full || !confirmed));
  const handled = useRef(false);
  useEffect(() => {
    if (done && !handled.current && session === account.session.get()) {
      handled.current = true;
      saved(done);
    }
  }, [done, saved, session]);

  // До выхода из формы сверка не должна заменить ввод сообщением о лимите.
  useEffect(
    () => () => {
      if (reviewed.current && session === account.session.get() && !handled.current)
        cache.setQueryData(["active"], reviewed.current);
    },
    [session, cache],
  );

  function change(key: string, value: string) {
    touch(true);
    setFields((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: "" }));
  }
  function input(key: string) {
    return {
      id: key,
      name: key,
      className: control,
      value: fields[key] ?? "",
      "aria-invalid": !!errors[key],
      "aria-describedby": errors[key] ? "err-" + key : undefined,
      onChange: (e: { target: { value: string } }) => change(key, e.target.value),
      onBlur: () => setErrors((prev) => ({ ...prev, [key]: validate(key, fields[key] ?? "") })),
    };
  }
  function error(key: string) {
    return (
      errors[key] && (
        <p className="small mt-1 text-danger" role="alert" id={"err-" + key}>
          {errors[key]}
        </p>
      )
    );
  }
  function field(key: string, label: string, multi = false) {
    const attributes = input(key);
    return (
      <div>
        <label htmlFor={key}>{label}</label>
        {multi ? (
          <textarea rows={3} {...attributes} />
        ) : (
          <input {...attributes} inputMode={key === "price.amountMinor" ? "decimal" : "text"} />
        )}
        {error(key)}
      </div>
    );
  }
  function select(key: string, label: string, options: string[]) {
    return (
      <div>
        <label htmlFor={key}>{label}</label>
        <select {...input(key)}>
          {options.map((value) => (
            <option value={value} key={value}>
              {value || "Не указан"}
            </option>
          ))}
        </select>
        {error(key)}
      </div>
    );
  }
  function show(messages: Fields) {
    setErrors(messages);
    expand(true);
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
  }
  async function checkList() {
    setReview("loading");
    confirm(false);
    try {
      const { data } = await api.GET(collection, {
        params: { path: { wid }, query: { status: "active" } },
        cache: "no-store",
      });
      reviewed.current = data?.items;
      setReview(data?.items ?? "error");
    } catch {
      setReview("error");
    }
  }
  async function submit() {
    if (disabled || !navigator.onLine || session !== account.session.get()) return;
    const messages: Fields = {};
    for (const [key, value] of Object.entries(fields)) {
      if (!custom && key.startsWith("cancellationPolicy.")) continue;
      const message = validate(key, value);
      if (message) messages[key] = message;
    }
    if (Object.keys(messages).length) return show(messages);
    setErrors({});
    setBusy(true);
    setRetry(false);
    try {
      const result = student
        ? await api.PATCH(resource, { params: { path: { wid, id: student.id } }, body: update })
        : await api.POST(collection, {
            params: { path: { wid } },
            body: {
              ...update,
              name: fields.name?.trim() ?? "",
              price: {
                amountMinor: minor(fields["price.amountMinor"] ?? "") ?? 0,
                currency: fields["price.currency"] as Student["price"]["currency"],
              },
              goals: goals.map((g) => g.trim()),
            },
          });
      if (session !== account.session.get()) return;
      if (result.data) {
        finish("student" in result.data ? result.data.student : result.data);
        return;
      }
      if (result.response.status >= 500) throw Error();
      if (result.response.status === 409 && result.error?.code === "student_limit_reached") {
        setErrors({ general: limit });
        return;
      }
      for (const detail of result.error?.details ?? []) {
        if (detail.path && Object.hasOwn(fields, detail.path)) {
          messages[detail.path] = detail.message;
          if (detail.path.startsWith("cancellationPolicy.")) setCustom(true);
        } else messages.general = "Не удалось сохранить. Проверьте данные.";
      }
      show(Object.keys(messages).length ? messages : { general: "Не удалось сохранить. Проверьте данные." });
    } catch {
      if (session !== account.session.get() || !form.current) return;
      if (student) {
        setRetry(true);
        setErrors({ general: "Не удалось сохранить изменения." });
      } else {
        setBusy(false);
        await checkList();
      }
    } finally {
      setBusy(false);
    }
  }
  function removeGoal(index: number) {
    const next = { ...fields };
    setGoalIds(goalIds.filter((_, i) => i !== index));
    goals.splice(index, 1);
    delete next["goals." + goals.length];
    goals.forEach((text, i) => {
      next["goals." + i] = text;
    });
    setFields(next);
    setErrors({});
  }

  return (
    <section className="min-w-0 rounded-xl border border-line bg-surface p-5">
      <h2 className="title-m mb-4">{student ? "Изменить профиль" : "Новый ученик"}</h2>
      {student?.status === "archived" && <p>В архиве</p>}
      {dirty && !done && !pending && <UnsavedChanges />}
      {error("general")}
      <form
        ref={form}
        noValidate
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset className="grid min-w-0 gap-4 disabled:opacity-75" disabled={!online || busy}>
          {field("name", "Имя *")}
          {!student && (
            <>
              <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-3">
                {field("price.amountMinor", "Цена урока *")}
                {select("price.currency", "Валюта *", ["RUB", "KZT", "USD"])}
              </div>
              <button
                className="body-strong min-h-11 rounded-lg bg-plum-soft text-plum-ink"
                type="button"
                aria-expanded={expanded}
                onClick={() => expand(!expanded)}
              >
                Ещё
              </button>
            </>
          )}
          {expanded && (
            <>
              {select("level", "Уровень", ["", "A1", "A2", "B1", "B2", "C1", "C2"])}
              <div>
                <ZoneField
                  input={input("timezone")}
                  value={fields.timezone ?? ""}
                  change={(value) => change("timezone", value)}
                />
                {error("timezone")}
                <p className="small mt-1 text-ink-muted">
                  Часовой пояс влияет на подсказку о местном времени ученика. Время уроков сохраняется.
                </p>
              </div>
              {optional.map((key) => (
                <div key={key}>{field(key, labels[key], key === "about" || key === "meetingPlace")}</div>
              ))}
              <fieldset className="grid gap-3">
                <legend className="body-strong mb-2">Политика отмены</legend>
                {[false, true].map((value) => (
                  <label key={String(value)} className="flex min-h-10 items-center gap-2">
                    <input
                      type="radio"
                      name="policy"
                      checked={custom === value}
                      onChange={() => {
                        touch(true);
                        setCustom(value);
                      }}
                    />
                    {value ? "Своя" : "Как в кабинете"}
                  </label>
                ))}
                {custom &&
                  policyKeys.map((part) => (
                    <div key={part}>{field("cancellationPolicy." + part, rules[part][0] + " *")}</div>
                  ))}
              </fieldset>
              {!student && (
                <>
                  {goalIds.map((goalId, i) => (
                    <div key={goalId}>
                      {field("goals." + i, "Цель " + (i + 1) + " *", true)}
                      <button type="button" className="min-h-11 text-danger" onClick={() => removeGoal(i)}>
                        Удалить цель
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="min-h-11 rounded-lg border border-line-strong"
                    onClick={() => {
                      setGoalIds([...goalIds, crypto.randomUUID()]);
                      change("goals." + goals.length, "");
                    }}
                  >
                    Добавить цель
                  </button>
                </>
              )}
            </>
          )}
        </fieldset>
        {review && (
          <div className="mt-5 grid gap-3 rounded-lg bg-sunken p-4">
            <p role="alert">Ученик мог сохраниться. Проверьте список, чтобы не создать дубль.</p>
            {review === "loading" ? (
              <p>Загрузка…</p>
            ) : review === "error" ? (
              <button type="button" disabled={!online} onClick={() => void checkList()}>
                Повторить загрузку
              </button>
            ) : (
              <>
                {review.length ? (
                  <ul>
                    {review.map((row) => (
                      <li key={row.id}>
                        {row.name} {row.level}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>Активных учеников нет.</p>
                )}
                {full ? (
                  <p>{limit}</p>
                ) : (
                  <label>
                    <input
                      type="checkbox"
                      disabled={!online || busy}
                      checked={confirmed}
                      onChange={(e) => confirm(e.target.checked)}
                    />{" "}
                    Понимаю риск дубля и хочу повторить создание
                  </label>
                )}
              </>
            )}
          </div>
        )}
        <button type="submit" disabled={disabled} className={action + " mt-6 w-full"}>
          {busy ? "Сохраняется…" : retry ? "Повторить" : "Сохранить"}
        </button>
      </form>
    </section>
  );
}
