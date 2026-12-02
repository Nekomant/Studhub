import { resolve } from "node:path";
import { startPath } from "@studhub/client-core";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// Адрес API для прокси. В dev это API на порту 3000. E2E подставляют порт своего процесса API.
// /healthz лежит на корне API, поэтому его проксируем так же, как /api: в prod обе группы адресов ведёт Caddy.
const apiTarget = process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3000";
const proxy = { "/api": apiTarget, "/healthz": apiTarget };

// Порт dev-сервера: по умолчанию 5173. Тест `pnpm dev` задаёт WEB_PORT и требует именно его (strictPort).
function readDevPort(value: string | undefined): number {
  if (value === undefined) return 5173;
  const port = Number(value);
  if (value.trim() === "" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`WEB_PORT задан неверно: «${value}». Нужно целое число от 1 до 65535.`);
  }
  return port;
}
const devPort = readDevPort(process.env.WEB_PORT);

// Страница прототипа нужна для отдельного ярлыка PWA. API открывает этот файл сборки только под флагом.
const prototypeHtml = "api/v1/auth/prototype/index.html";
const prototypeEntry = resolve(import.meta.dirname, prototypeHtml);

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // Новая версия не применяется молча (ТД §8, «prompt»). Баннер «Доступна новая версия» добавит этап 7:
      // пока обработчика нет, новый service worker начинает работать после закрытия всех вкладок. Регистрация в pwa.ts.
      registerType: "prompt",
      injectRegister: false,
      manifest: {
        name: "Studhub",
        short_name: "Studhub",
        description: "Ученики, расписание и оплаты частного репетитора",
        lang: "ru",
        start_url: startPath,
        scope: "/",
        display: "standalone",
        background_color: "#f6f2ea",
        theme_color: "#f6f2ea",
        icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
      },
      // Service worker кэширует только собранную статику (ТД §3, §8). Запросов к API он не перехватывает:
      // данными управляет TanStack Query. Адреса сервера не отдаём страницей-заменой при переходе.
      workbox: {
        globPatterns: ["**/*.{js,css,html,woff2,svg,png,ico,webmanifest}"],
        // При выключенном прототипе API отвечает 404, поэтому service worker не загружает его HTML при установке.
        globIgnores: ["**/node_modules/**/*", prototypeHtml],
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//, /^\/healthz/, /^\/ical\//, /^\/__test\//],
        cleanupOutdatedCaches: true,
      },
    }),
    {
      name: "studhub-oauth-prototype-manifest",
      enforce: "post",
      transformIndexHtml: {
        order: "post",
        handler(html, { filename }) {
          // VitePWA добавляет общий manifest во все HTML. У тестового входа уже указан свой.
          return filename === prototypeEntry
            ? html.replace('<link rel="manifest" href="/manifest.webmanifest">', "")
            : html;
        },
      },
    },
  ],
  build: {
    rolldownOptions: {
      input: [resolve(import.meta.dirname, "index.html"), prototypeEntry],
    },
  },
  resolve: { alias: { "@": resolve(import.meta.dirname, "src") } },
  server: { proxy, port: devPort, strictPort: process.env.WEB_PORT !== undefined },
  preview: { proxy },
});
