import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const screen = "/api/v1/auth/prototype";
const builtPage = resolve(import.meta.dirname, "../../../apps/web/dist", screen.slice(1), "index.html");

test.use({ serviceWorkers: "block" });

test("SH-013: экран входа показывает только подтверждённую тестовую сессию", async ({ page }) => {
  let sessionAvailable = true;
  await page.route(
    (url) => url.pathname === screen,
    (route) => route.fulfill({ path: builtPage, contentType: "text/html" }),
  );
  await page.route(
    (url) => url.pathname === `${screen}/session`,
    (route) =>
      sessionAvailable
        ? route.fulfill({ json: { name: "<strong>Анна</strong>" } })
        : route.fulfill({ status: 503, json: { code: "unavailable" } }),
  );

  await page.goto(screen);
  await expect(page.getByRole("heading", { name: "Проверка входа Studhub" })).toBeVisible();
  await expect(page.locator("link[rel=manifest]")).toHaveCount(1);
  await expect(page.locator("link[rel=manifest]")).toHaveAttribute("href", `${screen}/manifest.webmanifest`);
  await expect(page.getByRole("link", { name: "Войти через Яндекс ID" })).toHaveAttribute(
    "href",
    "/api/v1/auth/yandex/start",
  );
  await expect(page.getByRole("link", { name: "Войти через VK ID" })).toHaveAttribute("href", "/api/v1/auth/vk/start");
  const signedIn = page.getByText("Вы вошли как <strong>Анна</strong>.", { exact: false });
  await expect(signedIn).toBeVisible();
  await expect(page.locator("main strong")).toHaveCount(0);

  sessionAvailable = false;
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText("Не удалось проверить сессию.")).toBeVisible();
  await expect(signedIn).toHaveCount(0);
});
