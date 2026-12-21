import { appRoutes, startPath } from "@studhub/client-core";
import { createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router";
import { account } from "./api.ts";
import { Logout } from "./screens/access.tsx";
import { NotFound } from "./screens/not-found.tsx";
import { ServerStatus } from "./screens/server-status.tsx";
import { More, Settings } from "./screens/settings.tsx";
import { Stub } from "./screens/stub.tsx";
import { Students } from "./screens/students/index.tsx";
import { AppShell } from "./shell/app-shell.tsx";

// Маршруты строятся из карты в client-core (ТД §3, §8): адреса и подписи живут там, здесь только отрисовка.
const rootRoute = createRootRoute({ component: AppShell, notFoundComponent: NotFound });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: startPath, replace: true });
  },
});

function Today() {
  const session = account.session.get();
  return (
    <>
      {session.state === "active" && <p className="mt-3">{session.profile.displayName}</p>}
      <ServerStatus />
      <Logout />
    </>
  );
}

const screenRoutes = appRoutes
  .filter((entry) => entry.key !== "students")
  .map((entry) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path: entry.path,
      // Статус сервера на стартовом экране проверяет связь SPA с API; настоящий экран «Сегодня» его заменит.
      component: () =>
        entry.key === "more" ? (
          <More />
        ) : entry.key === "settings" ? (
          <Settings section="profile" />
        ) : (
          <Stub title={entry.label}>{entry.path === startPath ? <Today /> : null}</Stub>
        ),
    }),
  );

const sections = (["workspace", "data"] as const).map((section) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path: `/more/settings/${section}`,
    component: () => <Settings section={section} />,
  }),
);
const students = createRoute({ getParentRoute: () => rootRoute, path: "/students", component: Students });
const studentPages = ["new", "$id/overview", "$id/edit"].map((path) =>
  createRoute({ getParentRoute: () => students, path }),
);

export const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute, students.addChildren(studentPages), ...screenRoutes, ...sections]),
});
