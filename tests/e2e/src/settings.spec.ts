import { expect, type Page, test } from "@playwright/test";
import { signedIn } from "./support/session.ts";

const profile = "/more/settings/profile";
const workspace = "/more/settings/workspace";
const save = (page: Page) => page.getByRole("button", { name: "Сохранить" });
const initial = {
  id: "9bcf58df-3182-44d4-9235-6e3b95cec64a",
  name: "Кабинет",
  defaultTimezone: "Europe/Samara",
  defaultCurrency: "RUB",
  lateCancelWindowHours: 24,
  lateCancelChargePct: 100,
  noShowChargePct: 100,
  plan: "beta",
  storage: { usedBytes: 0, limitBytes: 20 * 1024 ** 3 },
};
async function setup(page: Page, first = false) {
  let settings = { ...initial };
  let user = { displayName: "Анна", timezone: "Europe/Samara", avatarUrl: "/api/v1/me/avatar" };
  const writes: unknown[] = [];
  await page.route("**/api/v1/me", (route) => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON();
      writes.push(body);
      user = { ...user, ...body };
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({
      json: {
        ...user,
        id: "1",
        workspaces: first ? [] : [{ id: initial.id, name: initial.name, role: "owner" }],
        consentsRequired: first
          ? ["terms", "pd_processing"].map((kind) => ({ kind, url: "/terms", version: "1" }))
          : [],
      },
    });
  });
  await page.route("**/api/v1/me/consents", (route) => {
    first = false;
    return route.fulfill({ json: { workspaceId: initial.id } });
  });
  await page.route("**/api/v1/workspaces/" + initial.id, (route) => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON();
      writes.push(body);
      settings = { ...settings, ...body };
    }
    return route.fulfill({ json: settings });
  });
  return writes;
}
async function chooseZone(page: Page) {
  await page.getByLabel("Часовой пояс").fill("Моск");
  await page.getByRole("option", { name: /Europe\/Moscow/ }).click();
}
test.use({ timezoneId: "Europe/Samara" });
test("[SH-022 AC-1] первые согласия, сохранение и пропуск", async ({ page }) => {
  for (const skip of [true, false]) {
    const writes = await setup(page, true);
    await page.goto("/consent");
    await page.getByRole("checkbox").first().check();
    await page.getByRole("checkbox").last().check();
    await page.getByRole("button", { name: "Начать" }).click();
    await expect(page.getByLabel("Часовой пояс")).toHaveValue("Europe/Samara");
    await expect(page.getByLabel("Валюта")).toHaveValue("RUB");
    await expect(page.getByLabel("Окно")).toHaveValue("24");
    await expect(page.getByLabel("Поздняя отмена")).toHaveValue("100");
    await expect(page.getByLabel("Неявка")).toHaveValue("100");
    await chooseZone(page);
    await page.getByLabel("Валюта").selectOption("KZT");
    await page.getByLabel("Окно").fill("4");
    await page.getByRole("button", { name: skip ? "Пропустить" : "Дальше" }).click();
    await expect(page).toHaveURL(/\/today$/);
    if (skip) expect(writes).toEqual([]);
    else
      expect(writes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ timezone: "Europe/Moscow" }),
          expect.objectContaining({
            defaultTimezone: "Europe/Moscow",
            defaultCurrency: "KZT",
            lateCancelWindowHours: 4,
          }),
        ]),
      );
    await page.goto("/onboarding/settings");
    await expect(page).toHaveURL(/\/today$/);
  }
});
test("[SH-022 AC-2] имя, аватар и поиск по городу", async ({ page }) => {
  await setup(page);
  await page.route("**/api/v1/me/avatar", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    }),
  );
  await page.goto(profile);
  await expect(page.getByRole("img", { name: "Аватар" })).toHaveAttribute("src", "/api/v1/me/avatar");
  await expect(page.getByRole("img", { name: "Аватар" })).toHaveJSProperty("naturalWidth", 1);
  await page.getByLabel("Имя").fill("Ирина");
  await chooseZone(page);
  await save(page).click();
  await expect(page.getByText("Сохранено")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Имя")).toHaveValue("Ирина");
  await expect(page.getByLabel("Часовой пояс")).toHaveValue("Europe/Moscow");
});
test("[SH-022 AC-3] кабинет проверяет границы и сохраняет политику", async ({ page }) => {
  const writes = await setup(page);
  await page.goto(workspace);
  await expect(page.getByText(/Бета/)).toBeVisible();
  await expect(page.getByText(/0 ГБ из 20 ГБ/)).toBeVisible();
  await expect(page.getByText(/Действует для учеников без своих значений/)).toBeVisible();
  for (const [label, bad, good] of [
    ["Название", " ", "Школа"],
    ["Окно", "169", "168"],
    ["Поздняя отмена", "101", "60"],
    ["Неявка", "-1", "0"],
  ] as const) {
    const field = page.getByLabel(label);
    await field.fill(bad);
    await save(page).click();
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("alert")).toBeVisible();
    await field.fill(good);
  }
  await page.getByLabel("Валюта").selectOption("USD");
  await save(page).click();
  await expect(page.getByText("Сохранено")).toBeVisible();
  expect(writes).toEqual([
    { name: "Школа", defaultCurrency: "USD", lateCancelWindowHours: 168, lateCancelChargePct: 60, noShowChargePct: 0 },
  ]);
});
test("[SH-022 AC-5] меню 375 и разделы слева от формы на 1280", async ({ page }) => {
  await signedIn(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/more");
  const main = page.getByRole("main");
  await expect(main.getByText(/Версия .+/)).toBeVisible();
  await main.getByRole("link", { name: "Настройки" }).click();
  await expect(page.getByLabel("Имя")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  for (const name of ["Профиль", "Кабинет", "Данные и аккаунт"]) {
    const box = await main.getByRole("link", { name }).boundingBox();
    const form = await page.getByLabel("Имя").boundingBox();
    expect(box && form && box.x + box.width <= form.x).toBe(true);
  }
});
test("[SH-022 AC-6] ошибка под полем и повтор после обрыва сети", async ({ page }) => {
  await setup(page);
  await page.goto(profile);
  const name = page.getByLabel("Имя");
  await name.fill("");
  await name.blur();
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert")).toBeVisible();
  await name.fill("Мария");
  let attempts = 0;
  await page.route("**/api/v1/me", (route) => (++attempts === 1 ? route.abort() : route.fallback()));
  await save(page).click();
  await expect(page.getByText("Сохранено")).toBeVisible();
  expect(attempts).toBe(2);
  await expect(name).toHaveValue("Мария");
});
test("[SH-022 AC-7] оформление хранится на устройстве и следует системе", async ({ page }) => {
  const writes = await setup(page);
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(profile);
  await expect(page.getByLabel("Как в системе")).toBeChecked();
  for (const [label, scheme] of [
    ["Тёмная", "dark"],
    ["Светлая", "light"],
  ] as const) {
    await page.getByLabel(label).check();
    await expect(page.locator("html")).toHaveCSS("color-scheme", scheme);
    await page.reload();
    await expect(page.getByLabel(label)).toBeChecked();
    await expect(page.locator("html")).toHaveCSS("color-scheme", scheme);
  }
  await page.getByLabel("Как в системе").check();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  expect(writes).toEqual([]);
});
test("[SH-022 AC-1] повтор после частичного сохранения обновляет только профиль", async ({ page }) => {
  const writes = await setup(page, true);
  await page.goto("/consent");
  await page.getByRole("checkbox").first().check();
  await page.getByRole("checkbox").last().check();
  await page.getByRole("button", { name: "Начать" }).click();
  await page.getByLabel("Валюта").selectOption("USD");
  await page.route("**/api/v1/me", (route) => route.fulfill({ status: 422, json: { code: "validation_failed" } }), {
    times: 1,
  });
  await page.getByRole("button", { name: "Дальше" }).click();
  await expect(page.getByText(/Кабинет сохранён/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Пропустить" })).toHaveCount(0);
  await page.getByRole("button", { name: "Дальше" }).click();
  await expect(page).toHaveURL(/\/today$/);
  expect(writes).toEqual([expect.objectContaining({ defaultCurrency: "USD" }), { timezone: "Europe/Samara" }]);
});
test("[SH-022 AC-6] после обрыва сети можно отменить переход и сохранить правки", async ({ page }) => {
  await setup(page);
  await page.clock.install();
  await page.goto(profile);
  const name = page.getByLabel("Имя");
  await name.fill("Елена");
  let attempts = 0;
  await page.route("**/api/v1/me", (route) => (++attempts <= 6 ? route.abort() : route.fallback()));
  await save(page).click();
  await expect
    .poll(
      async () => {
        await page.clock.fastForward(17000);
        return attempts;
      },
      { timeout: 8000, intervals: [100] },
    )
    .toBe(6);
  await expect(page.getByRole("button", { name: "Повторить" })).toBeVisible();
  await page.getByRole("link", { name: "Кабинет" }).click();
  await page.getByRole("button", { name: "Продолжить редактирование" }).click();
  await expect(name).toHaveValue("Елена");
  await page.getByRole("button", { name: "Повторить" }).click();
  await expect(page.getByText("Сохранено")).toBeVisible();
  await page.getByRole("link", { name: "Кабинет" }).click();
  await expect(page).toHaveURL(/\/workspace$/);
});
