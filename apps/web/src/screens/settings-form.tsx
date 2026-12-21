import type { Profile, paths } from "@studhub/client-core";
import { useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { account, api } from "../api.ts";
import { validZone, ZoneField } from "./zones.tsx";

const path = "/api/v1/workspaces/{wid}";
export type Workspace = paths[typeof path]["get"]["responses"][200]["content"]["application/json"];
const limits = { lateCancelWindowHours: 168, lateCancelChargePct: 100, noShowChargePct: 100 };
const fields = [
  ["lateCancelWindowHours", "Окно поздней отмены, ч"],
  ["lateCancelChargePct", "Поздняя отмена, % списания"],
  ["noShowChargePct", "Неявка, % списания"],
] as const;
type Errors = Record<string, string>;
function validate(name: string, value: string) {
  if (name === "displayName" || name === "name")
    return value.trim() && value.trim().length <= 100 ? "" : "Введите от 1 до 100 символов";
  if (name === "timezone") return validZone(value) ? "" : "Выберите часовой пояс из списка";
  const max = limits[name as keyof typeof limits];
  return max !== undefined && (!/^\d+$/.test(value) || Number(value) > max) ? `Введите целое число от 0 до ${max}` : "";
}

export function UnsavedChanges() {
  const dialog = useRef<HTMLDialogElement>(null);
  const blocker = useBlocker({ shouldBlockFn: () => true, withResolver: true });
  useEffect(() => {
    if (blocker.status === "blocked") dialog.current?.showModal();
  }, [blocker.status]);
  if (blocker.status !== "blocked") return null;
  return (
    <dialog
      ref={dialog}
      onCancel={blocker.reset}
      className="m-auto max-w-sm rounded-xl bg-surface p-6 text-ink backdrop:bg-black/40"
    >
      <h3 className="title-m">Отменить изменения?</h3>
      <p className="my-4">Если уйти, введённые данные потеряются.</p>
      <button className="min-h-12 w-full rounded-lg bg-plum px-4 text-on-plum" type="button" onClick={blocker.reset}>
        Продолжить редактирование
      </button>
      <button className="mt-2 min-h-12 w-full rounded-lg border border-line" type="button" onClick={blocker.proceed}>
        Отменить изменения
      </button>
    </dialog>
  );
}
type Props = { profile: Profile; online: boolean; workspace?: Workspace; proceed?: () => void };
export function SettingsForm({ profile, workspace, online, proceed }: Props) {
  const cache = useQueryClient();
  const [zone, setZone] = useState(proceed ? Intl.DateTimeFormat().resolvedOptions().timeZone : profile.timezone);
  const [currency, setCurrency] = useState<Workspace["defaultCurrency"]>(workspace?.defaultCurrency ?? "RUB");
  const [hours, setHours] = useState(String(workspace?.lateCancelWindowHours ?? 24));
  const [percent, setPercent] = useState(String(workspace?.lateCancelChargePct ?? 100));
  const [errors, setErrors] = useState<Errors>({});
  const [status, setStatus] = useState<"ready" | "busy" | "retry" | "saved" | "failed">("ready");
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [dirty, setDirty] = useState(false);
  const [started, setStarted] = useState(false);
  const [savedPolicy, setSavedPolicy] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const busy = status === "busy";
  const nameField = workspace ? "name" : "displayName";
  function field(name: string) {
    return {
      name,
      id: name,
      required: true,
      "aria-invalid": !!errors[name],
      "aria-describedby": errors[name] ? name + "-error" : undefined,
      onBlur: (event: React.FocusEvent<HTMLInputElement>) => {
        const message = validate(name, event.currentTarget.value);
        setErrors((prev) => ({ ...prev, [name]: message }));
      },
    };
  }
  function error(name: string) {
    return (
      errors[name] && (
        <p id={name + "-error"} role="alert" className="small text-danger">
          {errors[name]}
        </p>
      )
    );
  }
  async function save(form: HTMLFormElement) {
    const data = new FormData(form);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    function invalid(messages: Errors) {
      setErrors(messages);
      const first = form.elements.namedItem(Object.keys(messages)[0] ?? "");
      if (first instanceof HTMLElement) requestAnimationFrame(() => first.focus());
      else setStatus("failed");
    }
    const messages: Errors = {};
    for (const name of data.keys()) {
      const message = validate(name, value(name));
      if (message) messages[name] = message;
    }
    if (Object.keys(messages).length) {
      invalid(messages);
      return;
    }
    setErrors({});
    setStatus("busy");
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    const wid = workspace?.id ?? profile.workspaces[0]?.id;
    const policy = {
      defaultCurrency: currency,
      lateCancelWindowHours: Number(hours),
      lateCancelChargePct: Number(percent),
      noShowChargePct: Number(value("noShowChargePct")),
    };
    const fingerprint = JSON.stringify({ ...policy, defaultTimezone: zone });
    let saved = savedPolicy;
    if (proceed) setStarted(true);
    async function submit() {
      if (workspace || (proceed && saved !== fingerprint)) {
        if (!wid) throw Error();
        const body = workspace ? { ...policy, name: value("name") } : { ...policy, defaultTimezone: zone };
        const result = await api.PATCH(path, {
          params: { path: { wid } },
          body,
          signal,
          headers: { "Idempotency-Key": key },
        });
        if (!result.response.ok || workspace) return result;
        saved = fingerprint;
        setSavedPolicy(saved);
      }
      return api.PATCH("/api/v1/me", {
        body: proceed ? { timezone: zone } : { displayName: value("displayName"), timezone: zone },
        signal,
        headers: { "Idempotency-Key": key + "-profile" },
      });
    }
    for (const seconds of [0, 1, 2, 4, 8, 16]) {
      if (seconds) await new Promise((resolve) => window.setTimeout(resolve, seconds * 1000));
      if (signal.aborted) return;
      const result = await submit().catch(() => null);
      if (signal.aborted) return;
      if (!result || result.response.status >= 500) continue;
      if (!result.response.ok) {
        const details = result.error?.details;
        if (details?.length) {
          setStatus("ready");
          invalid(
            Object.fromEntries(
              details.map(({ path, message }) => [path === "defaultTimezone" ? "timezone" : path, message]),
            ),
          );
        } else setStatus("failed");
        return;
      }
      if (proceed) {
        proceed();
        return;
      }
      if (workspace) {
        const updated = result.data;
        if (updated) {
          cache.setQueryData(["workspace", wid], updated);
          setCurrency(updated.defaultCurrency);
          setHours(String(updated.lateCancelWindowHours));
          setPercent(String(updated.lateCancelChargePct));
          const name = form.elements.namedItem("name");
          if (name instanceof HTMLInputElement) name.value = updated.name;
        }
      } else {
        const displayName = value("displayName");
        account.session.set({ state: "active", profile: { ...profile, displayName, timezone: zone } });
      }
      setDirty(false);
      setStatus("saved");
      return;
    }
    setStatus("retry");
  }
  return (
    <form
      className="settings-form grid gap-4"
      noValidate
      onChange={() => {
        setDirty(true);
        setStatus("ready");
        setKey(crypto.randomUUID());
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (online && !busy) void save(event.currentTarget);
      }}
    >
      {!proceed && dirty && <UnsavedChanges />}
      {savedPolicy && <p role="status">Кабинет сохранён. Осталось сохранить часовой пояс профиля.</p>}
      {!online && <p role="status">Нет сети. Доступен только просмотр.</p>}
      {status === "failed" && <p role="alert">Не удалось сохранить. Проверьте данные.</p>}
      {status === "retry" && <p role="alert">Не сохранено. Повторить?</p>}
      <fieldset disabled={busy || !online} className="grid min-w-0 gap-4 disabled:opacity-70">
        {!proceed && (
          <div>
            <label htmlFor={nameField}>{workspace ? "Название кабинета" : "Имя"} *</label>
            <input {...field(nameField)} defaultValue={workspace?.name ?? profile.displayName} />
            {error(nameField)}
          </div>
        )}
        {!workspace && (
          <div>
            <ZoneField
              input={field("timezone")}
              value={zone}
              change={(value) => {
                setDirty(true);
                setZone(value);
                setErrors((prev) => ({ ...prev, timezone: "" }));
                setStatus("ready");
                setKey(crypto.randomUUID());
              }}
            />
            {error("timezone")}
          </div>
        )}
        {(workspace || proceed) && (
          <>
            <label>
              {workspace ? "Валюта для новых учеников" : "Валюта по умолчанию"} *
              <select
                name="defaultCurrency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value as Workspace["defaultCurrency"])}
              >
                <option value="RUB">₽ (RUB)</option>
                <option value="KZT">₸ (KZT)</option>
                <option value="USD">$ (USD)</option>
              </select>
              {error("defaultCurrency")}
            </label>
            <h3 className="body-strong border-t border-line pt-4">Политика отмены по умолчанию</h3>
            {fields.map(([name, label]) => (
              <div key={name}>
                <label htmlFor={name}>{label} *</label>
                <input
                  {...field(name)}
                  inputMode="numeric"
                  defaultValue={workspace?.[name] ?? (name === "lateCancelWindowHours" ? 24 : 100)}
                  onChange={(event) => {
                    if (name === "lateCancelWindowHours") setHours(event.target.value);
                    if (name === "lateCancelChargePct") setPercent(event.target.value);
                  }}
                />
                {error(name)}
              </div>
            ))}
            <p className="small text-ink-muted">
              {workspace
                ? "Действует для учеников без своих значений и только для уроков, статус которых изменится после этого"
                : `Если ученик отменит урок меньше чем за ${hours} ч, спишется ${percent}% цены`}
            </p>
          </>
        )}
        <button
          type="submit"
          onMouseDown={(event) => event.preventDefault()}
          className="min-h-12 rounded-lg bg-plum px-4 font-medium text-on-plum enabled:cursor-pointer enabled:hover:bg-plum-hover"
        >
          {busy ? "Сохраняется…" : status === "retry" ? "Повторить" : proceed ? "Дальше" : "Сохранить"}
        </button>
      </fieldset>
      {status === "saved" && <p role="status">Сохранено</p>}
      {proceed && !started && (
        <button
          type="button"
          disabled={busy}
          className="min-h-11 text-plum-ink enabled:cursor-pointer"
          onClick={proceed}
        >
          Пропустить
        </button>
      )}
    </form>
  );
}
