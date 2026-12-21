import type { Profile } from "@studhub/client-core";
import { useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { account, api } from "../api.ts";
import { SettingsForm } from "./settings-form.tsx";

const errors = new Map([
  ["cancelled", "Вход отменён"],
  ["failed", "Не удалось войти, попробуйте ещё раз"],
  ["provider_unavailable", "Яндекс ID сейчас недоступен. Попробуйте войти через VK ID"],
]);
const button =
  "min-h-12 w-full rounded-lg border border-line-strong px-4 py-3 font-medium disabled:opacity-50 enabled:cursor-pointer enabled:hover:bg-plum-soft";
const primary =
  "min-h-12 w-full rounded-lg bg-plum px-4 py-3 font-medium text-on-plum enabled:hover:bg-plum-hover disabled:opacity-50 enabled:cursor-pointer";
const link = "text-plum-ink underline underline-offset-2";
const onboardingPath = "/onboarding/settings";
const key = "studhub.return";
let signingOut = false;
const sessionEvents = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("studhub.session");
function destination() {
  const path = sessionStorage.getItem(key);
  if (path?.startsWith("/") && !/^\/[\\/]/.test(path) && new URL(path, location.origin).origin === location.origin)
    return path;
  return "/today";
}
export function watchNetwork(update: () => void) {
  window.addEventListener("online", update);
  window.addEventListener("offline", update);
  return () => {
    window.removeEventListener("online", update);
    window.removeEventListener("offline", update);
  };
}
function Login({ online }: { online: boolean }) {
  const message = errors.get(new URLSearchParams(location.search).get("error") ?? "");
  function enter(provider: string) {
    location.assign(`/api/v1/auth/${provider}/start?${new URLSearchParams({ returnTo: destination() })}`);
  }
  return (
    <>
      <h1 className="title-xl text-plum-ink">Studhub</h1>
      <p className="text-ink-muted">Ученики, расписание и оплаты частного репетитора</p>
      {message && (
        <p role="alert" className="text-danger">
          {message}
        </p>
      )}
      {!online && <p role="alert">Нет сети. Для входа нужен интернет</p>}
      <button type="button" className={primary} disabled={!online} onClick={() => enter("yandex")}>
        Войти с Яндекс ID
      </button>
      <button type="button" className={button} disabled={!online} onClick={() => enter("vk")}>
        Войти через VK ID
      </button>
      {import.meta.env.MODE === "test" && (
        <button type="button" className={button} disabled={!online} onClick={() => enter("test")}>
          Тестовый вход
        </button>
      )}
      <p className="small text-ink-muted">
        Продолжая, вы принимаете{" "}
        <a className={link} href="https://studshub.ru/legal/terms">
          Пользовательское соглашение
        </a>{" "}
        и{" "}
        <a className={link} href="https://studshub.ru/legal/privacy">
          Политику обработки ПДн
        </a>
      </p>
    </>
  );
}

export function Logout({ disabled = false, allowAll = false }: { disabled?: boolean; allowAll?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function end(all = false) {
    setBusy(true);
    try {
      const result = all ? await api.POST("/api/v1/auth/logout-all") : await api.POST("/api/v1/auth/logout");
      if (!result.response.ok) throw Error();
      sessionStorage.removeItem(key);
      cache.clear();
      sessionEvents?.postMessage("logout");
      signingOut = true;
      account.clear();
      location.replace("/login");
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }
  return (
    <div className="mt-4 max-w-sm">
      <button type="button" className={button} disabled={busy || disabled} onClick={() => end()}>
        Выйти
      </button>
      {allowAll && (
        <>
          <button
            type="button"
            className={button + " mt-3"}
            disabled={busy || disabled}
            onClick={() => dialog.current?.showModal()}
          >
            Выйти на всех устройствах
          </button>
          <dialog ref={dialog} className="m-auto max-w-sm rounded-xl bg-surface p-6 text-ink backdrop:bg-black/40">
            <h3 className="title-m">Выйти на всех устройствах?</h3>
            <p className="my-4">На каждом устройстве придётся войти заново.</p>
            <button
              className={primary}
              type="button"
              disabled={busy || disabled}
              onClick={() => {
                dialog.current?.close();
                void end(true);
              }}
            >
              Выйти
            </button>
            <button className={button + " mt-2"} type="button" onClick={() => dialog.current?.close()}>
              Отмена
            </button>
          </dialog>
        </>
      )}
      {failed && <p role="alert">Не удалось выйти. Попробуйте ещё раз.</p>}
    </div>
  );
}

const retryDelays = [1, 2, 4, 8, 16];

function Consent({ profile, online, onChanged }: { profile: Profile; online: boolean; onChanged: () => void }) {
  const updated = profile.workspaces.length > 0;
  const documents = profile.consentsRequired;
  const [checked, setChecked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"retry" | "failed" | null>(null);
  const [delay, setDelay] = useState(0);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function save() {
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError(null);
    // API записывает каждую недостающую версию один раз под блокировкой пользователя.
    const body = {
      consents: documents.map(({ kind, version }) => ({ kind, version })),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    try {
      for (const seconds of [0, ...retryDelays]) {
        if (seconds) {
          setDelay(seconds);
          await new Promise((resolve) => window.setTimeout(resolve, seconds * 1000));
          if (signal.aborted) return;
          setDelay(0);
        }
        const result = await api.POST("/api/v1/me/consents", { body, signal }).catch(() => null);
        if (signal.aborted) return;
        if (!result || result.response.status >= 500) continue;
        if (result.data) {
          if (updated) sessionStorage.removeItem(key);
          else sessionStorage.setItem(onboardingPath, profile.id);
          location.replace(updated ? "/today" : onboardingPath);
          return;
        }
        const code = result.error?.code;
        if (code === "consent_version_outdated" || code === "consent_incomplete") {
          onChanged();
          await account.refresh();
          return;
        }
        setError("failed");
        return;
      }
      setError("retry");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <h1 className="title-l">{updated ? "Мы обновили документы" : "Согласия"}</h1>
      {documents.map(({ kind, url }) => (
        <div key={kind} className="grid gap-1">
          <label className="flex min-h-11 items-center gap-3">
            <input
              type="checkbox"
              className="size-5 shrink-0 accent-plum"
              disabled={busy}
              checked={checked.includes(kind)}
              onChange={(event) =>
                setChecked(event.target.checked ? [...checked, kind] : checked.filter((item) => item !== kind))
              }
            />
            {kind === "terms"
              ? "Принимаю Пользовательское соглашение"
              : "Даю согласие на обработку персональных данных"}
          </label>
          <div className="small ml-8 flex flex-wrap gap-3">
            <a href={new URL(url, "https://studshub.ru").href} target="_blank" rel="noreferrer" className={link}>
              Читать документ
            </a>
            {updated && (
              <a
                href={new URL(url, "https://studshub.ru").href.split("#")[0] + "#changes"}
                target="_blank"
                rel="noreferrer"
                className={link}
              >
                Что изменилось
              </a>
            )}
          </div>
        </div>
      ))}
      {!online && <p role="alert">Нет сети. Для сохранения нужен интернет</p>}
      {delay > 0 && <p role="status">Повтор через {delay} с</p>}
      {error && (
        <p role="alert" className="text-danger">
          {error === "retry" ? "Не сохранено. Повторить?" : "Не удалось сохранить согласия. Проверьте данные."}
        </p>
      )}
      <button
        type="button"
        className={primary}
        disabled={busy || !online || checked.length !== documents.length}
        onClick={save}
      >
        {busy ? "Сохраняется…" : error === "retry" ? "Повторить" : "Начать"}
      </button>
      <Logout disabled={busy} />
    </>
  );
}

function Onboarding({ profile, online }: { profile: Profile; online: boolean }) {
  function proceed() {
    const next = destination();
    sessionStorage.removeItem(key);
    location.replace(next);
  }
  return (
    <>
      <p className="small text-ink-muted">1 из 2</p>
      <h1 className="title-l">Настройки</h1>
      <SettingsForm profile={profile} online={online} proceed={proceed} />
    </>
  );
}
export function Access({ children }: { children: ReactNode }) {
  const [changed, setChanged] = useState(false);
  const session = useSyncExternalStore(account.session.listen, account.session.get);
  const online = useSyncExternalStore(watchNetwork, () => navigator.onLine);
  useEffect(() => {
    function onLogout(event: MessageEvent) {
      if (event.data === "logout" && account.session.get().state === "active") {
        signingOut = true;
        sessionStorage.removeItem(key);
        account.clear();
      }
    }
    sessionEvents?.addEventListener("message", onLogout);
    function restore(event: PageTransitionEvent) {
      if (event.persisted) void account.refresh();
    }
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("pageshow", restore);
      sessionEvents?.removeEventListener("message", onLogout);
    };
  }, []);
  const login = location.pathname === "/login";
  const consent = location.pathname === "/consent";
  const onboarding = location.pathname === onboardingPath;
  const [first] = useState(() => sessionStorage.getItem(onboardingPath));
  useEffect(() => {
    sessionStorage.removeItem(onboardingPath);
  }, []);
  useEffect(() => {
    if (
      onboarding &&
      session.state === "active" &&
      !session.profile.consentsRequired.length &&
      first !== session.profile.id
    )
      location.replace("/today");
  }, [session, first, onboarding]);
  const guest = session.state === "guest" || (!online && session.state === "unavailable");
  const required = session.state === "active" && session.profile.consentsRequired.length > 0;
  useEffect(() => {
    if ((guest && !login) || (required && !consent)) {
      if (!signingOut && !login && !consent && !onboarding)
        sessionStorage.setItem(key, location.pathname + location.search + location.hash);
      location.replace(guest ? "/login" : "/consent");
    } else if (session.state === "active" && !required && !onboarding) {
      const next = destination();
      sessionStorage.removeItem(key);
      if (login || consent) location.replace(next);
    }
  }, [guest, login, required, consent, session, onboarding]);
  useEffect(() => {
    if (!online && session.state === "unavailable") {
      window.addEventListener("online", account.refresh);
      return () => window.removeEventListener("online", account.refresh);
    }
  }, [online, session]);
  if (session.state === "active" && !required && !login && !consent && !onboarding) return children;
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <section className="grid w-full max-w-md gap-4 rounded-xl border border-line bg-surface p-6 md:p-8">
        {guest && login ? (
          <Login online={online} />
        ) : session.state === "active" && required && consent ? (
          <>
            {changed && <p role="alert">Список документов изменился. Прочитайте их и подтвердите согласие заново.</p>}
            <Consent profile={session.profile} online={online} onChanged={() => setChanged(true)} />
          </>
        ) : session.state === "active" && !required && onboarding && first === session.profile.id ? (
          <Onboarding profile={session.profile} online={online} />
        ) : session.state === "unavailable" && online ? (
          <>
            <p role="alert">Не удалось проверить сессию</p>
            <button type="button" className={button} onClick={account.refresh}>
              Повторить
            </button>
          </>
        ) : (
          <p>Загрузка…</p>
        )}
      </section>
    </main>
  );
}
