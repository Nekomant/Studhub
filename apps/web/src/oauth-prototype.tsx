import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { api } from "./api.ts";
import { registerServiceWorker } from "./pwa.ts";
import "./styles.css";

const errors = {
  cancelled: "Вход отменён.",
  missing_cookie: "Браузер вернулся без cookie, с которой начался вход.",
  invalid_state: "Не удалось связать возврат с попыткой входа.",
  expired_attempt: "Время на вход истекло.",
  provider_failed: "Провайдер не подтвердил вход.",
};

function OAuthPrototype() {
  const session = useQuery({
    queryKey: ["oauth-prototype", "session"],
    retry: false,
    queryFn: async () => {
      const { data } = await api.GET("/api/v1/auth/prototype/session");
      if (!data) throw new Error("Состояние сессии недоступно");
      return data;
    },
  });
  const result = new URLSearchParams(window.location.search).get("result");
  const error = Object.entries(errors).find(([key]) => key === result)?.[1];
  const sessionName = !error && session.isSuccess && session.fetchStatus === "idle" ? session.data.name : null;
  let message = error;
  if (!message) {
    if (session.isError || session.isPaused) message = "Не удалось проверить сессию.";
    else if (session.isPending || session.isFetching) message = "Проверяем сессию…";
  }
  const signInLink = "inline-flex min-h-11 items-center rounded-md bg-sunken px-4 font-medium text-plum-ink";

  return (
    <main className="mx-auto max-w-md space-y-5 px-5 py-10">
      <h1 className="text-xl font-semibold">Проверка входа Studhub</h1>
      {message && <p role="status">{message}</p>}
      {sessionName && (
        <p>
          Вы вошли как {sessionName}.{" "}
          <a className="text-plum-ink underline" href="/api/v1/auth/prototype">
            Проверить сессию
          </a>
        </p>
      )}
      <div className="flex flex-col items-start gap-3">
        <a className={signInLink} href="/api/v1/auth/yandex/start">
          Войти через Яндекс ID
        </a>
        <a className={signInLink} href="/api/v1/auth/vk/start">
          Войти через VK ID
        </a>
      </div>
    </main>
  );
}

const container = document.getElementById("root");
if (!container) throw new Error("На странице проверки входа нет элемента #root");

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={new QueryClient()}>
      <OAuthPrototype />
    </QueryClientProvider>
  </StrictMode>,
);

// Тестовая PWA использует тот же service worker, что основное приложение Studhub.
registerServiceWorker();
