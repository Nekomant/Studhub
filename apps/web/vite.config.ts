import { resolve } from "node:path";
import { startPath } from "@studhub/client-core";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// Адрес API для прокси. В dev это API на порту 3000. E2E подставляют порт своего процесса API.
// /healthz лежит на корне API, поэтому его проксируем так же, как /api: в prod обе группы адресов ведёт Caddy.
const apiTarget = process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3000";
// Прокси сохраняет Host браузера, чтобы API мог сопоставить его с Origin.
const proxy = { "/api": { target: apiTarget, changeOrigin: false }, "/healthz": apiTarget };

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

export default defineConfig({
  define: {
    "import.meta.env.VITE_APP_VERSION": JSON.stringify(
      process.env.VITE_APP_VERSION ?? new Date().toISOString().slice(0, 10),
    ),
  },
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
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//, /^\/healthz/, /^\/ical\//, /^\/__test\//],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  resolve: { alias: { "@": resolve(import.meta.dirname, "src") } },
  server: { proxy, port: devPort, strictPort: process.env.WEB_PORT !== undefined },
  preview: { proxy },
});
