import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";
import { account, api } from "../api.ts";
import { Logout, watchNetwork } from "./access.tsx";
import { SettingsForm } from "./settings-form.tsx";
import { Appearance } from "./theme.tsx";

const sectionLink = "block rounded-md px-3 py-3 text-plum-ink hover:bg-sunken aria-[current=page]:bg-plum-soft";
export function More() {
  return (
    <section className="mx-auto max-w-xl p-4">
      <h1 className="title-l mb-5">Ещё</h1>
      <div className="grid gap-1 rounded-xl border border-line bg-surface p-2">
        <Link className={sectionLink} to="/more/payments">
          Оплаты и отчёт
        </Link>
        <Link className={sectionLink} to="/more/templates">
          Шаблоны сообщений
        </Link>
        <Link className={sectionLink} to="/more/settings/profile">
          Настройки
        </Link>
      </div>
      <p className="small mt-6 text-center text-ink-muted">Версия {import.meta.env.VITE_APP_VERSION}</p>
    </section>
  );
}
const labels = { profile: "Профиль", workspace: "Кабинет", data: "Данные и аккаунт" };
function size(bytes: number) {
  return (bytes / 1024 ** 3).toLocaleString("ru-RU", { maximumFractionDigits: 2 }) + " ГБ";
}
export function Settings({ section }: { section: keyof typeof labels }) {
  const online = useSyncExternalStore(watchNetwork, () => navigator.onLine);
  const session = account.session.get();
  const wid = account.workspace.get()?.id;
  const result = useQuery({
    queryKey: ["workspace", wid],
    enabled: section === "workspace" && !!wid,
    queryFn: async ({ signal }) => {
      if (!wid) throw Error();
      const { data } = await api.GET("/api/v1/workspaces/{wid}", { params: { path: { wid } }, signal });
      if (!data) throw Error();
      return data;
    },
  });
  if (session.state !== "active") return null;
  const { profile } = session;
  const workspace = result.data;
  return (
    <section className="mx-auto max-w-4xl p-4 md:p-8">
      <h1 className="title-l mb-5 md:title-xl">Настройки</h1>
      <div className="grid items-start gap-4 md:grid-cols-[12rem_minmax(0,1fr)]">
        <nav aria-label="Разделы настроек" className="grid gap-1">
          {Object.entries(labels).map(([id, label]) => (
            <Link key={id} className={sectionLink} to={`/more/settings/${id}`}>
              {label}
            </Link>
          ))}
        </nav>
        <div className="min-w-0 rounded-xl border border-line bg-surface p-4 md:p-6">
          <h2 className="title-m mb-4">{labels[section]}</h2>
          {section === "profile" && (
            <>
              {profile.avatarUrl === "/api/v1/me/avatar" && (
                <img
                  src={profile.avatarUrl}
                  onError={(e) => {
                    e.currentTarget.hidden = true;
                  }}
                  referrerPolicy="no-referrer"
                  className="mb-4 size-16 rounded-full object-cover"
                  alt="Аватар"
                />
              )}
              <SettingsForm profile={profile} online={online} />
              <Appearance />
            </>
          )}
          {section === "workspace" &&
            (workspace ? (
              <>
                <SettingsForm profile={profile} online={online} workspace={workspace} />
                <div className="mt-6 grid gap-2 border-t border-line pt-4">
                  <p>Тариф «{workspace.plan === "beta" ? "Бета" : workspace.plan}»</p>
                  <p>
                    Хранилище {size(workspace.storage.usedBytes)} из {size(workspace.storage.limitBytes)}
                  </p>
                </div>
              </>
            ) : result.isError ? (
              <button type="button" onClick={() => void result.refetch()}>
                Не удалось загрузить кабинет. Повторить
              </button>
            ) : (
              <p>{online ? "Загрузка…" : "Нет сети"}</p>
            ))}
          {section === "data" && <Logout disabled={!online} allowAll />}
        </div>
      </div>
    </section>
  );
}
