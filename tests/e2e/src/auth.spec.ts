import { expect, type Page, test } from "@playwright/test";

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
  await page.getByRole("button", { name: "Продолжить" }).click();
}

test("[SH-021 AC-1] вход возвращает к ученикам с параметрами и фрагментом", async ({ page }) => {
  await profile(page, false, true);
  await page.goto("/students?group=2#list");
  await expect(page).toHaveURL(/\/login(\?|$)/);
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await login(page).click();
  await accept(page);
  await continueToApp(page);
  await expect(page).toHaveURL(/\/students\?group=2#list$/);
  await expect(page.getByRole("heading", { name: "Ученики" })).toBeVisible();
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
