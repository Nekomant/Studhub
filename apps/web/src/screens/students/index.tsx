import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import { useState, useSyncExternalStore } from "react";
import { account, api } from "../../api.ts";
import { watchNetwork } from "../access.tsx";
import { StudentForm } from "./form.tsx";
import { action, collection, limit, type Row, resource, type Student } from "./model.ts";
import { Overview } from "./overview.tsx";

export function Students() {
  const session = account.session.get();
  const wid = account.workspace.get()?.id;
  if (session.state !== "active" || !wid) return <h1>Ученики</h1>;
  return <Directory key={session.profile.id + wid} wid={wid} timezone={session.profile.timezone} />;
}
// Кэш живёт только пока открыт раздел в данном кабинете.
function Directory(props: { wid: string; timezone: string }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false, staleTime: Infinity },
        },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <Page {...props} />
    </QueryClientProvider>
  );
}
function List({ items, online }: { items: Row[]; online: boolean }) {
  const [search, set] = useState("");
  const found = items.filter((row) => row.name.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <div className="grid content-start gap-4 pb-20 md:pb-0">
      {online && (
        <Link
          to="/students/new"
          className={action + " fixed right-4 bottom-[calc(var(--tabbar)+1rem)] shadow-lg md:static md:shadow-none"}
        >
          {items.length ? "Добавить" : "Добавить ученика"}
        </Link>
      )}
      {!items.length ? (
        <p>Учеников пока нет. Для начала укажите имя и цену урока.</p>
      ) : (
        <>
          <input
            className="min-h-11 w-full rounded-lg border border-line-strong bg-surface px-3"
            type="search"
            autoComplete="off"
            aria-label="Поиск по имени"
            placeholder="Поиск по имени"
            value={search}
            onChange={(e) => set(e.target.value)}
          />
          {found.length ? (
            <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
              {found.map((row) => (
                <li key={row.id}>
                  <Link
                    to="/students/$id/overview"
                    params={{ id: row.id }}
                    className="flex justify-between gap-2 rounded-lg p-4 hover:bg-sunken aria-[current=page]:bg-plum-soft aria-[current=page]:text-plum-ink"
                  >
                    <span>{row.name}</span>
                    <span>{row.level}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div>
              Совпадений нет.{" "}
              <button type="button" className="text-plum-ink underline" onClick={() => set("")}>
                Сбросить поиск
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
function Loading({ online, error, retry }: { online: boolean; error: boolean; retry: () => void }) {
  if (!online) return <p>Для загрузки нужен интернет.</p>;
  return error ? (
    <div role="alert">
      Не удалось загрузить данные.{" "}
      <button className={action} type="button" onClick={retry}>
        Повторить загрузку
      </button>
    </div>
  ) : (
    <p>Загрузка…</p>
  );
}
function Page({ wid, timezone }: { wid: string; timezone: string }) {
  const online = useSyncExternalStore(watchNetwork, () => navigator.onLine);
  const navigate = useNavigate();
  const cache = useQueryClient();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const { id } = useParams({ strict: false }) as { id?: string };
  const creating = path.endsWith("/new");
  const editing = path.endsWith("/edit");
  const list = useQuery({
    queryKey: ["active"],
    queryFn: async ({ signal }) => {
      const { data } = await api.GET(collection, {
        params: { path: { wid }, query: { status: "active" } },
        cache: "no-store",
        signal,
      });
      if (!data) throw Error();
      return data.items;
    },
  });
  const workspace = useQuery({
    queryKey: ["workspace"],
    enabled: creating,
    queryFn: async ({ signal }) => {
      const { data } = await api.GET("/api/v1/workspaces/{wid}", { params: { path: { wid } }, signal });
      if (!data) throw Error();
      return data;
    },
  });
  const card = useQuery({
    queryKey: ["student", id],
    enabled: !!id,
    queryFn: async ({ signal }) => {
      if (!id || !/^\w{8}-\w{4}-\w{4}-\w{4}-\w{12}$/.test(id)) return null;
      const { data, response } = await api.GET(resource, { params: { path: { wid, id } }, cache: "no-store", signal });
      if (response.status === 404) return null;
      if (!data) throw Error();
      return data;
    },
  });
  function saved(student: Student) {
    cache.setQueryData(["student", student.id], student);
    // refetch присоединяется к первому GET без данных, даже если тот начался до PATCH.
    void cache.cancelQueries({ queryKey: ["active"] }).then(() => list.refetch());
    void navigate({ to: "/students/$id/overview", params: { id: student.id }, replace: true });
  }
  const rows = list.data;
  function content() {
    if (creating) {
      if (!workspace.data || !rows)
        return (
          <Loading
            online={online}
            error={workspace.isError || list.isError}
            retry={() => {
              void workspace.refetch();
              void list.refetch();
            }}
          />
        );
      if (workspace.data.plan === "free" && rows.length >= 5) return <p role="alert">{limit}</p>;
      return (
        <StudentForm key="new" wid={wid} online={online} timezone={timezone} workspace={workspace.data} saved={saved} />
      );
    }
    if (!id) return null;
    if (card.data === null)
      return (
        <section>
          <h2 className="title-l">Не найдено</h2>
          <Link className="underline" to="/students">
            К списку
          </Link>
        </section>
      );
    if (!card.data) return <Loading online={online} error={card.isError} retry={() => void card.refetch()} />;
    if (editing)
      return <StudentForm key={id} wid={wid} online={online} timezone={timezone} student={card.data} saved={saved} />;
    return <Overview key={id} online={online} student={card.data} />;
  }
  return (
    <section className="mx-auto max-w-6xl p-4 [overflow-wrap:anywhere] md:p-8">
      <h1 className="title-l mb-5">Ученики</h1>
      {!online && (
        <p className="mb-4" role="alert">
          Нет сети. Изменения недоступны.
        </p>
      )}
      <div
        className={
          id && !editing ? "grid items-start gap-6 md:grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)]" : "mx-auto max-w-xl"
        }
      >
        {!editing && !creating && (
          <div className={id ? "hidden min-w-0 md:block" : "min-w-0"}>
            {rows ? <List items={rows} online={online} /> : null}
            {(!rows || list.isError) && (
              <Loading online={online} error={list.isError} retry={() => void list.refetch()} />
            )}
          </div>
        )}
        {content()}
      </div>
    </section>
  );
}
