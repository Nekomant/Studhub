import { expect, type Page, test } from "@playwright/test";
import { emptyStudents } from "./support/empty-students.ts";

const terms = { kind: "terms", version: "2", url: "/legal/terms" };
const processing = { kind: "pd_processing", version: "1", url: "/legal/pd-processing" };
const workspace = { id: "9bcf58df-3182-44d4-9235-6e3b95cec64a", name: "Мой кабинет", role: "owner" };
const login = (page: Page) => page.getByRole("button", { name: /тестов/i });
const start = (page: Page) => page.getByRole("button", { name: "Начать" });
const logout = (page: Page) => page.getByRole("button", { name: "Выйти" });
// У тестового OAuth один аккаунт. Его использует только сквозной сценарий UC-01 + UC-02.
async function profile(page: Page, returning = false, guest = false) {
  let required = returning ? [terms] : [processing, terms];
  await page.route("**/api/v1/me", (route) =>
    guest
      ? route.fulfill({ status: 401, json: { code: "unauthenticated" } })
      : route.fulfill({
          json: {
            id: "af10f46c-653a-48d3-b1da-3f86a840e0fa",
            displayName: "Анна",
            avatarUrl: null,
            timezone: "UTC",
            consentsRequired: required,
            workspaces: returning || !required.length ? [workspace] : [],
          },
        }),
  );
  await page.route("**/api/v1/auth/test/start*", (route) => {
    guest = false;
    return route.fulfill({ status: 302, headers: { location: "/consent" } });
  });
  await page.route("**/api/v1/me/consents", (route) => {
    expect(route.request().postDataJSON()).toEqual({
      consents: required.map(({ kind, version }) => ({ kind, version })),
      timezone: expect.any(String),
    });
    required = [];
    return route.fulfill({ json: { workspaceId: workspace.id } });
  });
  await page.route("**/api/v1/auth/logout", (route) => {
    expect(route.request().method()).toBe("POST");
    guest = true;
    return route.fulfill({ status: 204 });
  });
  return () => {
    required = [processing, terms];
  };
}
async function accept(page: Page) {
  await page.getByRole("checkbox", { name: /обработку персональных данных/ }).check();
  await page.getByRole("checkbox", { name: /Пользовательское соглашение/ }).check();
  await start(page).click();
}
async function continueToApp(page: Page) {
  await expect(page).toHaveURL(/\/onboarding\/settings$/);
  await expect(page.getByRole("heading", { name: "Настройки" })).toBeVisible();
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await page.getByRole("button", { name: "Пропустить" }).click();
}

test("[SH-021 AC-1] вход возвращает к ученикам с параметрами и фрагментом", async ({ page }) => {
  await profile(page, false, true);
  await emptyStudents(page, workspace.id);
  await page.goto("/students?group=2#list");
  await expect(page).toHaveURL(/\/login(\?|$)/);
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await login(page).click();
  await accept(page);
  await continueToApp(page);
  await expect(page).toHaveURL(/\/students\?group=2#list$/);
  await expect(page.getByRole("heading", { name: "Ученики" })).toBeVisible();
  await expect(page.getByText("Добавить ученика", { exact: true })).toBeVisible();
});
test("[SH-021 AC-2] ошибки провайдера и отсутствие сети", async ({ page, context }) => {
  for (const [error, message] of Object.entries({
    cancelled: "Вход отменён",
    failed: "Не удалось войти, попробуйте ещё раз",
    provider_unavailable: "Яндекс ID сейчас недоступен. Попробуйте войти через VK ID",
  })) {
    await page.goto("/login?error=" + error);
    await expect(page.getByText(message, { exact: true })).toBeVisible();
  }
  await context.setOffline(true);
  await expect(page.getByText("Нет сети. Для входа нужен интернет")).toBeVisible();
  for (const name of ["Войти с Яндекс ID", "Войти через VK ID", /тестов/i])
    await expect(page.getByRole("button", { name })).toBeDisabled();
  await context.setOffline(false);
  await expect(login(page)).toBeEnabled();
});
test("[SH-021 AC-3] первый вход требует оба согласия", async ({ page }) => {
  await profile(page);
  await page.goto("/");
  await expect(page).toHaveURL(/\/consent$/);
  const boxes = page.getByRole("checkbox");
  await expect(boxes).toHaveCount(2);
  await expect(start(page)).toBeDisabled();
  await boxes.first().check();
  await expect(start(page)).toBeDisabled();
  await boxes.last().check();
  await boxes.first().uncheck();
  await expect(start(page)).toBeDisabled();
  await boxes.first().check();
  await start(page).click();
  await continueToApp(page);
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByText(/Анна/)).toBeVisible();
});
test("[SH-021 AC-4] повторное согласие только с новой версией соглашения", async ({ page }) => {
  await profile(page, true);
  await page.goto("/students");
  await expect(page.getByRole("heading", { name: "Мы обновили документы" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Что изменилось" })).toHaveAttribute("href", /terms/);
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  await page.getByRole("checkbox", { name: /Пользовательское соглашение/ }).check();
  await start(page).click();
  await expect(page).toHaveURL(/\/today$/);
});
test("[SH-021 AC-5] выход со страницы согласий завершает сессию", async ({ page }) => {
  await profile(page);
  await page.goto("/consent");
  await logout(page).click();
  await expect(login(page)).toBeVisible();
  await page.goto("/today");
  await expect(page).toHaveURL(/\/login(\?|$)/);
});
test("[SH-021 AC-6] UC-01 и UC-02 через тестовый OAuth", async ({ page }) => {
  await page.goto("/");
  await login(page).click();
  await expect(page).toHaveURL(/\/consent$/);
  await accept(page);
  await continueToApp(page);
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByText(/Тестовый преподаватель/)).toBeVisible();
  await logout(page).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.reload();
  await login(page).click();
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByText(/Тестовый преподаватель/)).toBeVisible();
});

async function pauseOnConsent(page: Page) {
  const now = new Date("2026-01-01T12:00:00Z");
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 60000));
  await page.goto("/consent");
}

test("[SH-021 AC-3] после обрыва сети клиент повторяет сохранение через секунду", async ({ page }) => {
  await profile(page);
  let attempts = 0;
  await page.route("**/api/v1/me/consents", (route) => (++attempts === 1 ? route.abort() : route.fallback()));
  await pauseOnConsent(page);
  await accept(page);
  await expect(page.getByText("Повтор через 1 с")).toBeVisible();
  await expect(page.getByRole("button", { name: "Сохраняется…" })).toBeDisabled();
  await page.clock.fastForward(999);
  expect(attempts).toBe(1);
  await page.clock.fastForward(1);
  await expect(page).toHaveURL(/\/onboarding\/settings$/);
  expect(attempts).toBe(2);
});

test("[SH-021 AC-3] после пяти повторов при 503 доступен ручной повтор", async ({ page }) => {
  await profile(page);
  const bodies: unknown[] = [];
  await page.route("**/api/v1/me/consents", (route) => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length === 7) return route.fallback();
    return route.fulfill({ status: 503, json: { code: "unavailable" } });
  });
  await pauseOnConsent(page);
  await accept(page);
  for (const [index, seconds] of [1, 2, 4, 8, 16].entries()) {
    await expect(page.getByText(`Повтор через ${seconds} с`, { exact: true })).toBeVisible();
    await page.clock.fastForward(seconds * 1000 - 1);
    expect(bodies).toHaveLength(index + 1);
    await page.clock.fastForward(1);
  }
  await expect(page.getByText("Не сохранено. Повторить?")).toBeVisible();
  await page.clock.fastForward(60000);
  expect(bodies).toHaveLength(6);
  await page.getByRole("button", { name: "Повторить" }).click();
  await expect(page).toHaveURL(/\/onboarding\/settings$/);
  expect(bodies).toEqual(Array(7).fill(bodies[0]));
});

test("[SH-021 AC-4] при consent_incomplete клиент запрашивает актуальные согласия", async ({ page }) => {
  const change = await profile(page, true);
  let attempts = 0;
  await page.route("**/api/v1/me/consents", (route) => {
    if (++attempts > 1) return route.fallback();
    change();
    return route.fulfill({ status: 422, json: { code: "consent_incomplete" } });
  });
  await pauseOnConsent(page);
  await page.getByRole("checkbox").check();
  await start(page).click();
  await expect(page.getByRole("alert")).toContainText("Список документов изменился");
  const boxes = page.getByRole("checkbox");
  await expect(boxes).toHaveCount(2);
  await expect(boxes.first()).not.toBeChecked();
  await expect(boxes.last()).not.toBeChecked();
  await expect(start(page)).toBeDisabled();
  await page.clock.fastForward(60000);
  expect(attempts).toBe(1);
  await accept(page);
  await expect(page).toHaveURL(/\/today$/);
  expect(attempts).toBe(2);
});

// Сценарии OAuth используют одного пользователя и выполняются по очереди.
test.describe.configure({ mode: "default" });
test("[SH-022 AC-4] выход из одной и из обеих сессий OAuth", async ({ page, browser }) => {
  const other = await browser.newPage();
  try {
    await page.goto("/");
    await login(page).click();
    await expect(page).toHaveURL(/\/(today|consent)$/);
    if (page.url().endsWith("/consent")) {
      await accept(page);
      await expect(page).toHaveURL(/\/onboarding\/settings$/);
      await page.goto("/today");
    }
    await expect(page).toHaveURL(/\/today$/);
    await other.goto("/");
    await login(other).click();
    await expect(other).toHaveURL(/\/today$/);
    await page.goto("/more/settings/data");
    const heading = page.getByRole("heading", { name: "Данные и аккаунт" });
    const section = page.locator("section").filter({ has: heading });
    const exit = section.getByRole("button", { name: "Выйти", exact: true });
    const exitAll = section.getByRole("button", { name: "Выйти на всех устройствах" });
    await expect(exit).toBeVisible();
    await expect(exitAll).toBeVisible();
    await exit.click();
    await expect(login(page)).toBeVisible();
    await other.reload();
    await expect(other.getByText(/Тестовый преподаватель/)).toBeVisible();
    await login(page).click();
    await expect(page).toHaveURL(/\/today$/);
    await page.goto("/more/settings/data");
    await expect(exitAll).toBeVisible();
    await exitAll.click();
    await page.getByRole("dialog").getByRole("button", { name: "Выйти", exact: true }).click();
    await expect(login(page)).toBeVisible();
    await other.reload();
    await expect(login(other)).toBeVisible();
  } finally {
    await other.close();
  }
});

test("[SH-025 AC-3] UC-11 через тестовый OAuth и API", async ({ page }) => {
  await page.goto("/");
  await login(page).click();
  await expect(page).toHaveURL(/\/(today|consent)$/);
  if (page.url().endsWith("/consent")) {
    await accept(page);
    await continueToApp(page);
  }
  await page.getByRole("link", { name: "Ученики" }).click();
  await page.getByText("Добавить ученика", { exact: true }).click();
  await page.getByLabel("Имя").fill("Лида");
  await page.getByLabel("Цена").fill("0");
  await page.getByRole("button", { name: "Сохранить" }).click();
  await expect(page).toHaveURL(/\/students\/[^/]+\/overview$/);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Лида" })).toBeVisible();
  await expect(page.getByText("Целей нет")).toBeVisible();
  await page.getByRole("navigation").getByText("Ученики").click();
  await expect(page.getByRole("link", { name: "Лида" })).toHaveCount(1);
});
