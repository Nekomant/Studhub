import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { beforeAll, expect, it } from "vitest";
import { startTestApp, type TestApp } from "./support/test-app.ts";

let app: TestApp;
let fixtures: pg.Client;
const now = "2030-01-01T22:00:00.000Z";
beforeAll(async () => {
  app = await startTestApp();
  await app.setClock(now);
  // SQL-проверки используют одно соединение с копией БД этого файла.
  // Параллельные HTTP-запросы по-прежнему проходят через пул самого сервера.
  fixtures = new pg.Client({ connectionString: app.databaseUrl });
  await fixtures.connect();
  return async () => {
    await fixtures.end();
    await app.stop();
  };
});
async function query(sql: string, params: unknown[] = []) {
  return (await fixtures.query<Record<string, unknown>>(sql, params)).rows;
}
const root = "/api/v1/workspaces/{wid}/students";
const card = `${root}/{id}`,
  goals = `${card}/goals`,
  goal = `${goals}/{goalId}`;
const basic = { name: "Коля", price: { amountMinor: 0 } };
const policy = { lateCancelWindowHours: 0, lateCancelChargePct: 100, noShowChargePct: 0 };
const full = {
  ...basic,
  timezone: "US/Eastern",
  phone: "+1234567890",
  whatsappPhone: "+123456789012345",
  telegramUsername: "@user5",
  level: "C2",
  examDeadline: "2032-02-29",
  exam: "IELTS",
  meetingPlace: "Адрес",
  about: "Заметка",
  cancellationPolicy: policy,
  price: { amountMinor: Number.MAX_SAFE_INTEGER, currency: "USD" },
  goals: ["a", "b"],
};

async function session(kind = "bearer", userId?: string) {
  return (
    await app.request("/__test/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind, userId }),
    })
  ).json() as Promise<{ token: string; userId: string }>;
}
async function owner(plan = "beta") {
  const { userId, token } = await session();
  const headers = { authorization: `Bearer ${token}` };
  const { data } = await app.client.POST("/api/v1/me/consents", {
    headers,
    body: {
      timezone: "UTC",
      consents: [
        { kind: "pd_processing", version: "1" },
        { kind: "terms", version: "1" },
      ],
    },
  });
  if (!data?.workspaceId) throw Error("Нет кабинета");
  const wid = data.workspaceId;
  await query("update workspace set plan=$1, default_currency='KZT' where id=$2", [plan, wid]);
  await query("update \"user\" set timezone='Asia/Irkutsk' where id=$1", [userId]);
  return { wid, headers, userId };
}
type User = { wid: string; headers: Record<string, string>; id?: string; goalId?: string };
type Goal = { id: string; text: string; position: number; doneAt: string | null };
type Student = {
  id: string;
  name: string;
  goals: Goal[];
  price: { amountMinor: number; validFrom: string };
  status: string;
  level: string | null;
};
type Payload = Student & Goal & { student: Student; items: (Student & Goal)[] };
async function call(
  u: User,
  method: string,
  path: string,
  status: number,
  body?: unknown,
  field?: string,
  filter?: string,
) {
  const request = app.client.request as unknown as (
    method: string,
    path: string,
    options: object,
  ) => Promise<{ data: Payload; error: { code: string; details?: { path: string }[] }; response: Response }>;
  const { data, error, response } = await request(method, path, {
    headers: u.headers,
    params: { path: { wid: u.wid, id: u.id, goalId: u.goalId }, query: { status: filter } },
    body,
  });
  expect(response.status, `${method} ${path}`).toBe(status);
  if (status >= 400) {
    expect(response.headers.get("content-type")).toContain("application/problem+json");
    expect(error.code).toBe(
      status === 422
        ? "validation_failed"
        : status === 404
          ? "not_found"
          : status === 401
            ? "unauthenticated"
            : status === 409
              ? "student_limit_reached"
              : status === 500
                ? "internal_error"
                : field,
    );
    if (status === 422) expect(error.details?.map((d) => d.path)).toContain(field);
    expect(JSON.stringify(error)).not.toContain("SensitiveMarker");
  }
  if (status === 204) expect(data).toBeUndefined();
  return data;
}
const create = async (u: User, body: object = basic) => (await call(u, "post", root, 201, body)).student;
const get = (u: User) => call(u, "get", card, 200);
const patch = (u: User, body: object) => call(u, "patch", card, 200, body);
const archive = (id: string) => query("update student set status='archived', archived_at=now() where id=$1", [id]);
async function counts(u: User) {
  const [row] = await query(
    `select (select count(*)::int from student where workspace_id=$1) as students,
            (select count(*)::int from student_price where workspace_id=$1) as prices,
            (select count(*)::int from goal where workspace_id=$1) as goals`,
    [u.wid],
  );
  return [row?.students, row?.prices, row?.goals];
}

it("[SH-024 AC-1] миграция работает на пустой базе и поверх существующего кабинета", async () => {
  const u = await owner();
  expect(await counts(u)).toEqual([0, 0, 0]);
  const client = new pg.Client({ connectionString: app.databaseUrl });
  await client.connect();
  try {
    await client.query("begin");
    await client.query("drop table goal,student_price,student");
    await client.query(readFileSync(new URL("../../../apps/api/drizzle/0007_students.sql", import.meta.url), "utf8"));
    expect(
      (await client.query("select * from workspace_member where workspace_id=$1 and user_id=$2", [u.wid, u.userId]))
        .rowCount,
    ).toBe(1);
    await client.query("select * from student,student_price,goal");
    await client.query("commit");
  } finally {
    await client.end();
  }
  expect(
    (await app.client.GET("/api/v1/workspaces/{wid}", { headers: u.headers, params: { path: { wid: u.wid } } }))
      .response.status,
  ).toBe(200);
});
it("[SH-024 AC-1] база отклоняет нарушения изоляции, диапазонов и уникальности", async () => {
  const u = await owner(),
    other = await owner();
  const [{ id } = {}] = await query(
    "insert into student(workspace_id,name,timezone,currency) values($1,'a','UTC','USD') returning id",
    [u.wid],
  );
  for (const change of [
    "status='X'",
    "currency='XXX'",
    "level='XX'",
    "late_cancel_window_hours=0",
    "late_cancel_window_hours=169,no_show_charge_pct=0,late_cancel_charge_pct=0",
    "late_cancel_window_hours=0,no_show_charge_pct=-1,late_cancel_charge_pct=101",
  ]) {
    await expect(query(`update student set ${change} where id=$1`, [id])).rejects.toMatchObject({ code: "23514" });
  }
  const price =
    "insert into student_price(workspace_id,student_id,price_minor,valid_from) values($1,$2,$3,current_date)";
  const target = "insert into goal(workspace_id,student_id,position,text) values($1,$2,$3,'a')";
  for (const sql of [price, target]) {
    for (const [wid, n, code] of [
      [other.wid, 0, "23503"],
      [null, 0, "23502"],
      [u.wid, -1, "23514"],
    ])
      await expect(query(sql, [wid, id, n])).rejects.toMatchObject({ code });
  }
  await query(price, [u.wid, id, 0]);
  await expect(query(price, [u.wid, id, 1])).rejects.toMatchObject({ code: "23505" });
});
it("[SH-024 AC-2] первая цена начинается сегодня в зоне профиля", async () => {
  const u = await owner();
  const result = await call(u, "post", root, 201, basic);
  expect(result).toMatchObject({
    warnings: [],
    student: {
      name: "Коля",
      status: "active",
      timezone: "Asia/Irkutsk",
      price: { amountMinor: 0, currency: "KZT", validFrom: "2030-01-02" },
      goals: [],
      archivedAt: null,
      phone: null,
      cancellationPolicy: null,
    },
  });
  expect(await counts(u)).toEqual([1, 1, 0]);
  const student = await create(u, full);
  await query("update workspace set default_currency='RUB' where id=$1", [u.wid]);
  await query("update \"user\" set timezone='UTC' where id=$1", [u.userId]);
  expect(student).toMatchObject({
    ...full,
    price: { ...full.price, validFrom: "2030-01-02" },
    goals: [
      { text: "a", position: 0, doneAt: null },
      { text: "b", position: 1, doneAt: null },
    ],
  });
  for (const s of [student, result.student]) expect(await get({ ...u, id: s.id })).toEqual(s);
});
async function failSave(u: User) {
  await query("alter table goal add constraint reject_marker check (text <> 'SensitiveMarker')");
  try {
    await call(u, "post", root, 500, { ...basic, name: "SensitiveMarker", goals: ["a", "SensitiveMarker"] });
  } finally {
    await query("alter table goal drop constraint reject_marker");
  }
}
it("[SH-024 AC-2] ошибка второй цели откатывает создание", async () => {
  const u = await owner();
  await failSave(u);
  expect(await counts(u)).toEqual([0, 0, 0]);
});
it("[SH-024 AC-3] список не обрезан, фильтруется и содержит только своих", async () => {
  const u = await owner();
  await create(await owner());
  expect(await call(u, "get", root, 200)).toEqual({ items: [], nextCursor: null });
  const rows = [];
  for (let i = 0; i < 31; i++) {
    const { id, name, level } = await create(u, { ...basic, name: i ? "А" : "Б" });
    if (!i) await archive(id);
    const row = { id, name, level, status: i ? "active" : "archived" };
    expect(await get({ ...u, id })).toMatchObject(row);
    rows.push(row);
  }
  rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  for (const status of [undefined, "active", "archived"])
    expect(await call(u, "get", root, 200, undefined, undefined, status)).toEqual({
      items: rows.filter((r) => !status || r.status === status),
      nextCursor: null,
    });
  for (const filter of ["", "other"]) await call(u, "get", root, 422, undefined, "status", filter);
});
it("[SH-024 AC-4] архивный профиль меняется частично и наследует актуальную политику после сброса", async () => {
  const user = await owner();
  const s = await create(user, full),
    u = { ...user, id: s.id };
  await archive(s.id);
  const settings = (n: number) => query("update workspace set late_cancel_window_hours=$1 where id=$2", [n, u.wid]);
  await settings(20);
  const changes = { timezone: "UTC", phone: null, telegramUsername: null, whatsappPhone: null };
  const updated = await patch(u, changes);
  expect(updated).toMatchObject({
    ...s,
    ...changes,
    status: "archived",
    archivedAt: expect.any(String),
    effectiveCancellationPolicy: policy,
  });
  expect(await get(u)).toEqual(updated);
  expect(await patch(u, { cancellationPolicy: null })).toMatchObject({
    cancellationPolicy: null,
    effectiveCancellationPolicy: { lateCancelWindowHours: 20 },
  });
  await settings(21);
  expect(await get(u)).toMatchObject({ effectiveCancellationPolicy: { lateCancelWindowHours: 21 } });
});
it("[SH-024 AC-5] допустимые границы профиля и нормализация", async () => {
  const u = await owner();
  const fields = {
    name: "a".repeat(100),
    exam: "e".repeat(100),
    about: "a".repeat(5000),
    meetingPlace: "m".repeat(500),
    level: "A1",
    cancellationPolicy: { lateCancelWindowHours: 168, noShowChargePct: 100, lateCancelChargePct: 0 },
  };
  const s = await create(u, { ...full, ...fields, phone: "+123 456 7890", telegramUsername: "t".repeat(32) });
  expect(s).toMatchObject({
    ...full,
    ...fields,
    goals: [{ text: "a" }, { text: "b" }],
    telegramUsername: `@${"t".repeat(32)}`,
  });
  expect(await patch({ ...u, id: s.id }, { name: " А ", telegramUsername: "@user5", level: "C2" })).toMatchObject({
    name: "А",
    telegramUsername: "@user5",
    level: "C2",
  });
});
it("[SH-024 AC-5] неверные поля не изменяют профиль и не создают записи", async () => {
  const user = await owner();
  const s = await create(user),
    u = { ...user, id: s.id };
  for (const [key, values] of Object.entries({
    name: ["  ", null, "a".repeat(101)],
    timezone: [null, "Bad"],
    phone: ["1234567890", "+123"],
    whatsappPhone: ["+1234567890123456"],
    telegramUsername: ["abcd", "@@user5", "a".repeat(33)],
    level: ["D1"],
    examDeadline: ["2031-02-29"],
    about: ["a\0", "a".repeat(5001)],
    exam: ["a".repeat(101)],
    meetingPlace: ["a".repeat(501)],
    unknown: [0],
  })) {
    for (const v of values) {
      await call(u, "post", root, 422, { ...basic, [key]: v }, key);
      await call(u, "patch", card, 422, { level: "B1", [key]: v }, key);
    }
  }
  for (const key of Object.keys(policy))
    for (const v of [-1, 0.5, 169, undefined]) {
      const body = { cancellationPolicy: { ...policy, [key]: v } };
      await call(u, "post", root, 422, { ...basic, ...body }, `cancellationPolicy.${key}`);
      await call(u, "patch", card, 422, body, `cancellationPolicy.${key}`);
    }
  for (const amountMinor of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1])
    await call(u, "post", root, 422, { ...basic, price: { amountMinor } }, "price.amountMinor");
  await call(u, "post", root, 422, { ...basic, price: { amountMinor: 1, currency: "EUR" } }, "price.currency");
  for (const key of ["name", "price"]) await call(u, "post", root, 422, { ...basic, [key]: undefined }, key);
  for (const key of ["currency", "price", "status", "consentReceivedOn", "goals"])
    await call(u, "patch", card, 422, { name: "X", [key]: null }, key);
  await call(u, "patch", card, 422, {}, "(корень)");
  const res = await app.request(root.replace("{wid}", u.wid), {
    method: "POST",
    headers: { ...u.headers, "content-type": "application/json" },
    body: "{",
  });
  expect(res.status).toBe(400);
  expect(await res.json()).toMatchObject({ code: "invalid_request" });
  expect(await get(u)).toEqual(s);
  expect(await counts(u)).toEqual([1, 1, 0]);
});
it("[SH-024 AC-6] карточка выбирает цену на дату преподавателя, включая дни до первой цены", async () => {
  const user = await owner();
  const { id } = await create(user, { ...basic, timezone: "America/New_York" });
  const u = { ...user, id };
  await query(
    "insert into student_price(workspace_id,student_id,price_minor,valid_from) values($1,$2,2,'2030-01-04'),($1,$2,3,'2030-01-06')",
    [u.wid, id],
  );
  try {
    for (const [day, amountMinor] of [0, 0, 0, 2, 2, 3, 3].entries()) {
      await app.setClock(new Date(Date.parse(now) + (day - 1) * 86400000));
      expect((await get(u)).price.amountMinor).toBe(amountMinor);
    }
  } finally {
    await app.setClock(now);
  }
});
it("[SH-024 AC-7] два запроса на последнее место Free дают ровно одну запись", async () => {
  const u = await owner("free");
  await archive((await create(u)).id);
  for (let i = 0; i < 4; i++) await create(u);
  const attempt = () =>
    app.client.POST("/api/v1/workspaces/{wid}/students", {
      headers: u.headers,
      params: { path: { wid: u.wid } },
      body: { ...basic, goals: ["a"] },
    });
  expect((await Promise.all([attempt(), attempt()])).map((r) => r.response.status).sort()).toEqual([201, 409]);
  await call(u, "post", root, 409, basic);
  expect(await counts(u)).toEqual([6, 6, 1]);
  await create(await owner("free"));
  for (const plan of ["beta", "pro"]) {
    const other = await owner(plan);
    for (let i = 0; i < 6; i++) await create(other);
  }
});
it("[SH-024 AC-8] отметки, перестановки, удаление и одновременное добавление", async () => {
  const user = await owner(),
    u = { ...user, id: (await create(user)).id };
  const list = async (texts: string[]) => {
    const result = await call(u, "get", goals, 200);
    expect(result).toMatchObject({ items: texts.map((text, position) => ({ text, position })), nextCursor: null });
    expect(result.items).toEqual((await get(u)).goals);
  };
  await list([]);
  const add = (text: string) => call(u, "post", goals, 201, { text });
  const a = await add(" a "),
    b = await add("b"),
    c = await add("c");
  const change = (g: Goal, body: object) => call({ ...u, goalId: g.id }, "patch", goal, 200, body);
  expect(await change(a, { text: "A", done: true })).toMatchObject({ text: "A", doneAt: now });
  await app.setClock(new Date(Date.parse(now) + 1000));
  try {
    expect((await change(a, { done: true })).doneAt).toBe(now);
  } finally {
    await app.setClock(now);
  }
  expect((await change(a, { done: false })).doneAt).toBeNull();
  await change(c, { position: 0 });
  await list(["c", "A", "b"]);
  await change(c, { position: 2 });
  await list(["A", "b", "c"]);
  await Promise.all([add("d"), change(b, { position: 0 })]);
  await list(["b", "A", "c", "d"]);
  for (const code of [204, 404]) await call({ ...u, goalId: a.id }, "delete", goal, code);
  await list(["b", "c", "d"]);
});
it("[SH-024 AC-8] проверка текста и позиции цели", async () => {
  const user = await owner();
  const u = { ...user, id: (await create(user)).id };
  const g = await call(u, "post", goals, 201, { text: "x".repeat(5000) });
  for (const text of [" ", "x".repeat(5001)]) {
    await call(u, "post", root, 422, { ...basic, goals: ["a", text] }, "goals.1");
    await call(u, "post", goals, 422, { text }, "text");
  }
  for (const body of [{}, { position: -1 }, { position: 1 }, { position: 0.5 }, { done: 1 }, { text: " " }]) {
    await call({ ...u, goalId: g.id }, "patch", goal, 422, body, Object.keys(body)[0] ?? "(корень)");
  }
  expect((await get(u)).goals).toEqual([g]);
  expect(await counts(u)).toEqual([1, 1, 1]);
});
const operations = [
  ["get", root],
  ["post", root, basic],
  ["get", card],
  ["patch", card, { name: "X" }],
  ["get", goals],
  ["post", goals, { text: "x" }],
  ["patch", goal, { done: true }],
  ["delete", goal],
] as const;
it("[SH-024 AC-9] все операции проверяют сессию, согласия и Origin", async () => {
  const user = await owner();
  const cookie = `sh_session=${(await session("cookie", user.userId)).token}`;
  const authorization = `Bearer ${(await session()).token}`;
  for (const [method, path, body] of operations) {
    const u = { ...user, id: randomUUID(), goalId: randomUUID() };
    await call({ ...u, headers: {} }, method, path, 401, body);
    await call({ ...u, headers: { authorization } }, method, path, 403, body, "consent_required");
    if (method !== "get")
      for (const headers of [{ cookie }, { cookie, origin: "https://other.example" }] as Record<string, string>[])
        await call({ ...u, headers }, method, path, 403, body, "origin_mismatch");
  }
  await create({ ...user, headers: { cookie, origin: app.baseUrl } });
  await create(user);
});
it("[SH-024 AC-9] для каждого маршрута чужие и неверные идентификаторы дают 404", async () => {
  const user = await owner(),
    other = await owner();
  const own = await create(user, full),
    second = await create(user, full),
    foreign = await create(other, full);
  function first(s: Student) {
    if (!s.goals[0]) throw Error("Нет цели");
    return s.goals[0].id;
  }
  const u = { ...user, id: own.id, goalId: first(own) };
  for (const [method, path, body] of operations) {
    for (const wid of [other.wid, randomUUID(), "bad"]) await call({ ...u, wid }, method, path, 404, body);
    if (path !== root)
      for (const id of [foreign.id, randomUUID(), "bad"]) await call({ ...u, id }, method, path, 404, body);
    if (path === goal)
      for (const goalId of [first(second), first(foreign), randomUUID(), "bad"])
        await call({ ...u, goalId }, method, path, 404, body);
  }
  expect(await get({ ...other, id: foreign.id })).toEqual(foreign);
  expect(await get({ ...user, id: second.id })).toEqual(second);
});
it("[SH-024 AC-10] контракт и клиент охватывают все восемь операций", async () => {
  const spec = JSON.parse(readFileSync(new URL("../../../apps/api/openapi.json", import.meta.url), "utf8"));
  for (const [method, path] of operations) {
    const { responses } = spec.paths[path]?.[method] ?? {};
    expect(responses).toBeDefined();
    for (const status of [401, 403, 404, method === "post" ? 201 : method === "delete" ? 204 : 200])
      expect(responses[status]).toBeDefined();
  }
  const user = await owner();
  const s = await create(user);
  const u = { ...user, id: s.id };
  await call(u, "get", root, 200);
  await get(u);
  await patch(u, { name: "SensitiveMarker" });
  const g = await call(u, "post", goals, 201, { text: "SensitiveMarker" });
  await call(u, "get", goals, 200);
  await call({ ...u, goalId: g.id }, "patch", goal, 200, { done: true });
  await call({ ...u, goalId: g.id }, "delete", goal, 204);
});
it("[SH-024 AC-10] ошибки, события и логи не раскрывают данные", async () => {
  const user = await owner();
  await create(user, { ...basic, name: "SensitiveMarker" });
  await call(user, "post", root, 422, { ...basic, level: "SensitiveMarker" }, "level");
  await failSave(user);
  const events = await query("select * from product_event where workspace_id=$1", [user.wid]);
  for (const secret of ["SensitiveMarker", user.headers.authorization.slice(7)])
    expect(JSON.stringify(events) + app.logs()).not.toContain(secret);
});
