import { expect, type Page, test } from "@playwright/test";
import { signedIn } from "./support/session.ts";

const base = "**/api/v1/workspaces/9bcf58df-3182-44d4-9235-6e3b95cec64a";
const policy = { lateCancelWindowHours: 24, lateCancelChargePct: 50, noShowChargePct: 100 };
function row(i: number) {
  return {
    id: "9bcf58df-3182-44d4-9235-" + String(i).padStart(12, "0"),
    name: i < 2 ? "Вера" : "Мария" + i,
    status: "active",
    level: "A2",
  };
}
const id = row(0).id;
const overview = "/students/" + id + "/overview";
const card = {
  ...row(0),
  timezone: "UTC",
  price: { amountMinor: 0, currency: "KZT" },
  cancellationPolicy: null,
  effectiveCancellationPolicy: policy,
  goals: [],
  phone: "+79876543210",
  telegramUsername: null,
  whatsappPhone: null,
  meetingPlace: null,
  exam: null,
  examDeadline: null,
  about: null,
};
async function setup(page: Page, count = 0, plan = "beta") {
  await signedIn(page);
  let items = Array.from({ length: count }, (_, i) => row(i));
  let current = { ...card };
  const writes: unknown[] = [];
  let reads = 0;
  await page.route(base, (r) =>
    r.fulfill({ json: { plan, defaultCurrency: "KZT", defaultTimezone: "Europe/Samara", ...policy } }),
  );
  await page.route(/\/workspaces\/9bcf58df-3182-44d4-9235-6e3b95cec64a\/students(?:[/?].*)?$/, (r) => {
    const req = r.request();
    const url = new URL(req.url());
    if (req.method() === "GET") {
      if (url.pathname.endsWith("/students")) {
        reads++;
        expect(url.searchParams.get("status")).toBe("active");
        return r.fulfill({ json: { items } });
      }
      const match = items.find((x) => url.pathname.endsWith(x.id));
      return match
        ? r.fulfill({ json: { ...current, ...match } })
        : r.fulfill({ status: 404, json: { code: "not_found" } });
    }
    const body = req.postDataJSON();
    writes.push(body);
    current = {
      ...current,
      ...body,
      goals:
        body.goals?.map((text: string, position: number) => ({ text, position, id: String(position), doneAt: null })) ??
        current.goals,
    };
    items = [current];
    return req.method() === "POST"
      ? r.fulfill({ status: 201, json: { student: current } })
      : r.fulfill({ json: current });
  });
  return { writes, reads: () => reads };
}
const save = (p: Page) => p.getByRole("button", { name: "Сохранить" });
const search = (p: Page) => p.getByLabel("Поиск");
const links = (p: Page) => p.locator('a[href$="/overview"]');
const field = (p: Page, label: string) => p.getByLabel(label).first();
async function create(page: Page, price = "0") {
  await page.goto("/students/new");
  await field(page, "Имя").fill("Вера");
  await field(page, "Цена").fill(price);
}
test("[SH-025 AC-1] пустой кабинет, порядок активных и локальный поиск", async ({ page }) => {
  await setup(page);
  await page.goto("/students");
  await expect(page.getByText("Добавить ученика", { exact: true })).toBeVisible();
  const state = await setup(page, 31);
  await page.reload();
  await expect(links(page)).toHaveCount(31);
  const before = state.reads();
  for (let i = 0; i < 31; i++)
    await expect(links(page).nth(i)).toHaveAttribute("href", "/students/" + row(i).id + "/overview");
  await search(page).fill(" ЕР ");
  await expect(links(page)).toHaveCount(2);
  await search(page).clear();
  await expect(links(page)).toHaveCount(31);
  await search(page).fill("Ян");
  await expect(links(page)).toHaveCount(0);
  await page.getByText("Сбросить поиск").click();
  await expect(links(page)).toHaveCount(31);
  expect(state.reads()).toBe(before);
});
test("[SH-025 AC-2] список и обзор на двух ширинах и в обеих темах", async ({ page }) => {
  await setup(page, 3);
  for (const width of [375, 1280])
    for (const colorScheme of ["dark", "light"] as const) {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ colorScheme });
      await page.goto("/students");
      await links(page).first().click();
      await expect(page).toHaveURL(overview);
      await page.reload();
      await expect(page.getByRole("heading", { name: "Вера" })).toBeVisible();
      const tab = page.getByRole("navigation").getByText("Ученики");
      await expect(page.getByRole("link", { name: "Ученики", exact: true })).toHaveAttribute("aria-current", "page");
      await expect(search(page)).toBeVisible({ visible: width >= 768 });
      if (width >= 768) {
        await links(page).last().click();
        await expect(page.getByRole("heading", { name: "Мария2" })).toBeVisible();
      }
      await tab.click();
      await expect(page).toHaveURL("/students");
    }
});
test("[SH-025 AC-3] зона профиля, валюта кабинета и один запрос", async ({ page }) => {
  const { writes } = await setup(page);
  await create(page);
  const gate = Promise.withResolvers<void>();
  await page.route(base + "/students", async (r) => {
    await gate.promise;
    await r.fallback();
  });
  await save(page).click();
  await expect(page.getByRole("button", { name: "Сохраняется…" })).toBeDisabled();
  await page.keyboard.press("Enter");
  gate.resolve();
  await expect(page).toHaveURL(overview);
  await page.reload();
  await expect(page.getByText("Целей нет")).toBeVisible();
  for (const part of ["0 KZT", "UTC", "Как в кабинете"]) await expect(page.locator("main")).toContainText(part);
  expect(writes).toEqual([expect.objectContaining({ timezone: "UTC", price: { amountMinor: 0, currency: "KZT" } })]);
  await expect(links(page)).toHaveCount(1);
});
test("[SH-025 AC-3] заполненный профиль и архив", async ({ page }) => {
  const { writes } = await setup(page);
  await create(page);
  await page.getByText("Ещё", { exact: true }).filter({ visible: true }).click();
  await field(page, "Валюта").selectOption("USD");
  await field(page, "Уровень").selectOption("B1");
  for (const [label, value] of [
    ["Часовой пояс", "Asia/Tokyo"],
    ["Телефон", "+12345678901"],
    ["WhatsApp", "+12345678902"],
    ["Telegram", "@abcde"],
    ["Место встречи", "Класс"],
    ["Название экзамена", "IELTS"],
    ["Дата экзамена", "2028-02-29"],
    ["О себе", "Текст"],
  ] as const)
    await field(page, label).fill(value);
  for (const i of [1, 2]) {
    await page.getByText("Добавить цель").click();
    await field(page, "Цель " + i).fill("Задача " + i);
  }
  await save(page).click();
  await expect(page.getByText("Задача 2")).toBeVisible();
  expect(writes[0]).toMatchObject({
    goals: ["Задача 1", "Задача 2"],
    timezone: "Asia/Tokyo",
    examDeadline: "2028-02-29",
    level: "B1",
  });
  for (const text of [
    "USD",
    "Asia/Tokyo",
    "+12345678901",
    "+12345678902",
    "@abcde",
    "Класс",
    "IELTS",
    "Текст",
    "29.02.2028",
  ])
    await expect(page.locator("main")).toContainText(text);
  await page.route(base + "/students/" + id, (r) =>
    r.fulfill({
      json: { ...card, status: "archived", goals: [{ id: "a", text: "Готово", doneAt: "2026-01-01T00:00:00Z" }] },
    }),
  );
  await page.reload();
  await expect(page.getByText("В архиве")).toBeVisible();
  await expect(page.locator("main")).toContainText(/Выполнен/);
});
test("[SH-025 AC-4] точные сотые и границы", async ({ page }) => {
  const { writes } = await setup(page);
  await create(page);
  for (const price of ["", "-1", "1.123", "90071992547409,92"]) {
    await field(page, "Цена").fill(price);
    await save(page).click();
    await expect(field(page, "Цена")).toBeFocused();
  }
  expect(writes).toEqual([]);
  for (const [price, currency, amountMinor, text] of [
    ["0,01", "RUB", 1, "0,01"],
    ["1500.50", "KZT", 150050, "1 500,50"],
    ["90071992547409,91", "USD", Number.MAX_SAFE_INTEGER, "90 071 992 547 409,91"],
    ["10", "USD", 1000, "10"],
  ] as const) {
    await field(page, "Цена").fill(price);
    await field(page, "Валюта").selectOption(currency);
    await save(page).click();
    await expect(page.locator("main")).toContainText(text + " " + currency);
    expect(writes.at(-1)).toMatchObject({ price: { currency, amountMinor } });
    await create(page);
  }
});
test("[SH-025 AC-5] ошибки ввода, пути сервера и сохранение значений", async ({ page }) => {
  const { writes } = await setup(page);
  await create(page);
  await page.getByText("Ещё", { exact: true }).filter({ visible: true }).click();
  for (const i of [1, 2]) {
    await page.getByText("Добавить цель").click();
    await field(page, "Цель " + i).fill("План");
  }
  await field(page, "Своя").check();
  for (const [label, bad, good] of [
    ["Имя", [" ", "x".repeat(101)], "Я".repeat(100)],
    ["Цель 2", [" ", "x".repeat(5001)], "ц".repeat(5000)],
    ["Часовой пояс", ["Bad/zone"], "UTC"],
    ["Telegram", ["abcd", "@" + "x".repeat(33)], "x".repeat(32)],
    ["Телефон", ["1234567890"], "+1 234567890"],
    ["WhatsApp", ["+123456789"], "+123456789012345"],
    ["Место встречи", ["x".repeat(501)], "x".repeat(500)],
    ["О себе", ["x".repeat(5001)], "x".repeat(5000)],
    ["Название экзамена", ["x".repeat(101)], "x".repeat(100)],
    ["Дата экзамена", ["2027-02-29"], "2028-02-29"],
    ["Окно", ["", "-1", "169", "0.5"], "168"],
    ["Поздняя отмена", ["101"], "0"],
    ["Неявка", ["-1"], "100"],
  ] as const) {
    const input = field(page, label);
    for (const v of bad) {
      await input.fill(v);
      await input.blur();
      await expect(input).toHaveAttribute("aria-invalid", "true");
    }
    await input.fill(good);
  }
  expect(writes).toEqual([]);
  await page.route(base + "/students", (r) =>
    r.fulfill({
      status: 422,
      json: {
        code: "validation_failed",
        details: [
          { path: "goals.1", message: "Ошибка цели" },
          { path: "price.amountMinor", message: "Ошибка суммы" },
        ],
      },
    }),
  );
  await save(page).click();
  await expect(field(page, "Цена")).toBeFocused();
  await expect(field(page, "Цель 2")).toHaveAccessibleDescription("Ошибка цели");
  await expect(field(page, "Имя")).toHaveValue("Я".repeat(100));
  await page.route(base + "/students", (r) => r.fulfill({ status: 422, json: { code: "validation_failed" } }));
  await save(page).click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await page.unroute(base + "/students");
  await save(page).click();
  await expect(page).toHaveURL(overview);
  expect(writes[0]).toMatchObject({
    cancellationPolicy: { lateCancelWindowHours: 168, lateCancelChargePct: 0, noShowChargePct: 100 },
  });
});
test("[SH-025 AC-6] PATCH только изменений и сброс политики", async ({ page }) => {
  const { writes } = await setup(page, 1);
  await page.goto(overview);
  await page.getByText("Изменить").click();
  await expect(save(page)).toBeDisabled();
  await field(page, "Имя").fill("Ира");
  await field(page, "Часовой пояс").fill("Asia/Tokyo");
  await field(page, "Уровень").selectOption("B2");
  await field(page, "Телефон").clear();
  await field(page, "Своя").check();
  await field(page, "Окно").fill("0");
  await field(page, "Поздняя отмена").fill("50");
  await field(page, "Неявка").fill("100");
  await save(page).click();
  await expect(links(page)).toContainText("Ира");
  await page.getByText("Изменить").click();
  await field(page, "Как в кабинете").check();
  await save(page).click();
  await expect(page).toHaveURL(overview);
  expect(writes).toEqual([
    {
      name: "Ира",
      timezone: "Asia/Tokyo",
      level: "B2",
      phone: null,
      cancellationPolicy: { ...policy, lateCancelWindowHours: 0 },
    },
    { cancellationPolicy: null },
  ]);
});
test("[SH-025 AC-7] Free при открытии и конфликте, beta и pro", async ({ page }) => {
  page.on("dialog", (d) => d.accept());
  await setup(page, 5, "free");
  await page.goto("/students/new");
  await expect(page.getByText(/архивировать/i)).toBeVisible();
  await expect(save(page)).toHaveCount(0);
  await setup(page, 4, "free");
  await create(page);
  await page.route(base + "/students", (r) => r.fulfill({ status: 409, json: { code: "student_limit_reached" } }));
  await save(page).click();
  await expect(page.getByText(/архивировать/i)).toBeVisible();
  await expect(field(page, "Имя")).toHaveValue("Вера");
  await page.unroute(base + "/students");
  for (const plan of ["beta", "pro"]) {
    await setup(page, 5, plan);
    await create(page);
    await save(page).click();
    await expect(page).toHaveURL(overview);
  }
});
test("[SH-025 AC-8] выход, отключение сети и повтор правки", async ({ page, context }) => {
  const { writes } = await setup(page, 1);
  for (const path of ["/students/new", "/students/" + id + "/edit"]) {
    await page.goto("/students");
    await expect(search(page)).toBeVisible();
    await page.goto(path);
    await field(page, "Имя").fill("Ира");
    await context.setOffline(true);
    await expect(save(page)).toBeDisabled();
    await context.setOffline(false);
    await page.getByRole("link", { name: "Сегодня" }).click();
    await page.getByText("Продолжить редактирование").click();
    await expect(field(page, "Имя")).toHaveValue("Ира");
    await page.getByRole("link", { name: "Ученики", exact: true }).click();
    await page.getByRole("button", { name: "Отменить изменения" }).click();
    await expect(page).toHaveURL("/students");
  }
  expect(writes).toEqual([]);
  await page.goto("/students/" + id + "/edit");
  await field(page, "Имя").fill("Ира");
  await page.route(base + "/students/" + id, (r) => r.abort(), { times: 1 });
  await save(page).click();
  await page.getByRole("button", { name: "Повторить" }).click();
  await expect(page).toHaveURL(overview);
  expect(writes).toEqual([{ name: "Ира" }]);
});
test("[SH-025 AC-8] повтор создания только после сверки и подтверждения", async ({ page }) => {
  page.on("dialog", (d) => d.accept());
  for (const count of [4, 3]) {
    await setup(page, count, "free");
    await create(page);
    let posts = 0;
    await page.route(base + "/students", (r) => (++posts === 1 ? r.abort() : r.fulfill({ status: 503, json: {} })));
    await page.route(base + "/students?*", (r) => r.abort(), { times: 1 });
    await save(page).click();
    await expect(save(page)).toBeDisabled();
    await page.route(base + "/students?*", (r) =>
      r.fulfill({ json: { items: Array.from({ length: count + 1 }, (_, i) => row(i)) } }),
    );
    await page.getByRole("button", { name: "Повторить загрузку" }).click();
    await expect(page.locator("main")).toContainText("Мария2");
    await expect(save(page)).toBeDisabled();
    expect(posts).toBe(1);
    if (count === 4) await expect(page.getByText(/архивировать/i)).toBeVisible();
    else {
      await page.getByRole("checkbox", { name: /дубл/ }).check();
      await save(page).click();
      await expect.poll(() => posts).toBe(2);
    }
    await page.unroute(base + "/students");
    await page.unroute(base + "/students?*");
  }
});
test("[SH-025 AC-9] недоступный профиль и истекшая сессия", async ({ page }) => {
  await setup(page);
  for (const key of [id, row(2).id, "bad"]) {
    await page.goto("/students/" + key + "/overview");
    await expect(page.getByText("Не найдено", { exact: true })).toBeVisible();
    await page.getByText("К списку", { exact: true }).click();
    await expect(page).toHaveURL("/students");
  }
  let guest = false;
  await page.route(base + "/students/" + id, (r) => {
    guest = true;
    return r.fulfill({ status: 401, json: {} });
  });
  await page.route("**/api/v1/me", (r) => (guest ? r.fulfill({ status: 401, json: {} }) : r.fallback()));
  await page.goto(overview);
  await expect(page).toHaveURL(/login/);
  expect(guest).toBe(true);

  await page.goto(overview);
  await expect(page).toHaveURL(/login/);
});
test("[SH-025 AC-9] пользовательский текст не становится ссылкой или разметкой", async ({ page }) => {
  await setup(page, 1);
  const secret = "privateTestMarker";
  const place = "javascript:alert(1)";
  await page.route(base + "/students/" + id, (r) =>
    r.fulfill({ json: { ...card, meetingPlace: place, about: "<b>" + secret + "</b>" } }),
  );
  await page.goto(overview);
  await expect(page.getByText(place)).toBeVisible();
  await expect(page.getByText("<b>" + secret + "</b>")).toBeVisible();
  await expect(page.locator('a[href^="javascript"]')).toHaveCount(0);
  await search(page).fill(secret);
  expect(page.url()).not.toContain(secret);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(secret);
});
test("[SH-025 AC-9] согласия по 403 при загрузке карточки", async ({ page }) => {
  await setup(page);
  let required = false;
  await page.route(base + "/students/" + id, (r) => {
    required = true;
    return r.fulfill({ status: 403, json: { code: "consent_required" } });
  });
  await page.route("**/api/v1/me", (r) =>
    required
      ? r.fulfill({
          json: { id: "new", workspaces: [], consentsRequired: [{ kind: "terms", url: "/terms", version: "2" }] },
        })
      : r.fallback(),
  );
  await page.goto(overview);
  await expect(page).toHaveURL(/consent/);
  await expect(page.getByText("Вера")).toHaveCount(0);
});
test("[SH-025 AC-9] выход в соседней вкладке отменяет даже незавершённый вход", async ({ page, context }) => {
  await setup(page, 1);
  const other = await context.newPage();
  await signedIn(other);
  await other.route("**/api/v1/auth/logout", (r) => r.fulfill({ status: 204 }));
  await other.goto("/today");
  const pending = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route("**/api/v1/me", async (r) => {
    if (new URL(r.request().frame().url()).pathname === "/login") return r.fulfill({ status: 401, json: {} });
    pending.resolve();
    await release.promise;
    await r.fallback();
  });
  await page.goto(overview);
  await pending.promise;
  await expect(page.getByText("Загрузка…")).toBeVisible();
  await other.getByRole("button", { name: "Выйти" }).click();
  try {
    await expect(page).toHaveURL(/login/);
  } finally {
    release.resolve();
  }
  await expect(page.getByText("Войти с Яндекс ID")).toBeVisible();
  await expect(page.getByText("Вера")).toHaveCount(0);
});
test("[SH-025 AC-8] нельзя отменить уже отправленное создание и потерять сверку", async ({ page }) => {
  await setup(page, 2);
  await create(page);
  const gate = Promise.withResolvers<void>();
  await page.route(base + "/students", async (r) => {
    await gate.promise;
    await r.abort();
  });
  await save(page).click();
  await expect(page.getByRole("button", { name: "Сохраняется…" })).toBeDisabled();
  await page.getByRole("link", { name: "Сегодня" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL("/students/new");
  gate.resolve();
  await expect(page.getByRole("checkbox", { name: /дубл/ })).toBeVisible();
  await expect(save(page)).toBeDisabled();
});
test("[SH-025 AC-6] позднее чтение списка и попытка ухода во время PATCH", async ({ page }) => {
  await setup(page, 1);
  const gate = Promise.withResolvers<void>();
  const initial = Promise.withResolvers<void>();
  await page.route(
    base + "/students?*",
    async (r) => {
      initial.resolve();
      await gate.promise;
      await r.fulfill({ json: { items: [row(0)] } });
    },
    { times: 1 },
  );
  await page.goto("/students/" + id + "/edit");
  await initial.promise;
  await field(page, "Имя").fill("Саша");
  const patch = Promise.withResolvers<void>();
  await page.route(base + "/students/" + id, async (r) => {
    await patch.promise;
    await r.fallback();
  });
  await save(page).click();
  await expect(page.getByRole("button", { name: "Сохраняется…" })).toBeDisabled();
  await page.getByRole("link", { name: "Сегодня" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  patch.resolve();
  await expect(page).toHaveURL(overview);
  gate.resolve();
  await expect(links(page)).toContainText("Саша");
  await expect(page.getByRole("heading", { name: "Саша" })).toBeVisible();
});
