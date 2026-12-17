import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { queryDatabase } from "./support/postgres.ts";
import { startTestApp, type TestApp } from "./support/test-app.ts";

const DAY = 86_400_000;
const NOW = new Date("2031-02-03T04:05:06.000Z");
const ME = "/api/v1/me";
const LOGOUT = "/api/v1/auth/logout";
const LOGOUT_ALL = "/api/v1/auth/logout-all";
const TABLES = ["user", "auth_identity", "session", "consent", "workspace", "workspace_member", "product_event"];

let app: TestApp | undefined;

beforeAll(async () => {
  app = await startTestApp();
});

afterAll(async () => {
  await app?.stop();
});

function testApp(): TestApp {
  if (!app) throw new Error("Тестовое приложение не запущено");
  return app;
}

function query(sql: string, params: unknown[] = []) {
  return queryDatabase(testApp().databaseUrl, sql, params);
}

function afterDays(days: number, from = NOW): Date {
  return new Date(from.getTime() + days * DAY);
}

async function setClock(now = NOW) {
  expect((await testApp().setClock(now)).status, "POST /__test/clock").toBe(200);
}

async function issueSession(kind: "cookie" | "bearer", userId?: string) {
  // Тестовый маршрут SH-016 создаёт пользователя, если userId не передан, и выдаёт сессию обычным способом.
  const response = await testApp().request("/__test/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind, userId }),
  });
  expect(response.ok, `POST /__test/sessions вернул ${response.status}`).toBe(true);
  const session = (await response.json()) as { userId: string; token: string };
  expect(session).toMatchObject({ userId: expect.stringMatching(/\S/), token: expect.stringMatching(/\S/) });
  return { ...session, cookie: sessionCookie(response) };
}

function sessionCookie(response: Response) {
  return response.headers.getSetCookie().find((cookie) => cookie.startsWith("sh_session="));
}

function expectPersistentCookie(cookie: string | undefined, now: Date) {
  expect(cookie ?? "").toMatch(/^sh_session=[^;]+/);
  expect(cookie ?? "").toMatch(/;\s*HttpOnly(?:;|$)/i);
  expect(cookie ?? "").toMatch(/;\s*Secure(?:;|$)/i);
  expect(cookie ?? "").toMatch(/;\s*SameSite=Lax(?:;|$)/i);
  const maxAge = /;\s*Max-Age=(\d+)(?:;|$)/i.exec(cookie ?? "")?.[1];
  if (maxAge !== undefined) {
    expect(Number(maxAge)).toBe((90 * DAY) / 1000);
  } else {
    const expires = /;\s*Expires=([^;]+)/i.exec(cookie ?? "")?.[1];
    expect(expires).toBe(afterDays(90, now).toUTCString());
  }
}

function cookieHeaders(token: string) {
  return { cookie: `sh_session=${encodeURIComponent(token)}` };
}

function bearerHeaders(token: string) {
  return { authorization: `Bearer ${token}` };
}

function expectProblem({ response, error }: { response: Response; error?: unknown }, status: number, code: string) {
  expect(response.status, `${response.url} должен вернуть ${code}`).toBe(status);
  expect(response.headers.get("content-type")).toMatch(/^application\/problem\+json(?:;|$)/i);
  expect(error).toMatchObject({ code });
}

function sessionExpirations(userId: string) {
  return query("SELECT expires_at FROM session WHERE user_id = $1", [userId]);
}

async function addWorkspace(ownerId: string, name: string) {
  const [workspace] = await query(
    `INSERT INTO workspace (name, plan, default_currency, default_timezone)
     VALUES ($1, 'beta', 'RUB', 'Europe/Samara') RETURNING id`,
    [name],
  );
  const id = workspace?.id;
  expect(typeof id).toBe("string");
  await query("INSERT INTO workspace_member (workspace_id, user_id, role) VALUES ($1, $2, 'owner')", [id, ownerId]);
  return { id, name, role: "owner" };
}

it("[SH-016 AC-1] миграции создают таблицы и ограничения для пользователей, кабинетов и событий", async () => {
  const tables = await query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name = ANY($1)`,
    [TABLES],
  );
  expect(tables.map((row) => row.table_name).sort()).toEqual([...TABLES].sort());

  const uuidKeys = ["user", "auth_identity", "consent", "workspace", "product_event"];
  const keys = await query(
    `SELECT table_name, data_type, column_default
     FROM information_schema.columns
     WHERE table_schema = 'public' AND column_name = 'id' AND table_name = ANY($1)`,
    [uuidKeys],
  );
  expect(keys).toHaveLength(uuidKeys.length);
  for (const key of keys) {
    expect(key.data_type, String(key.table_name)).toBe("uuid");
    expect(key.column_default, String(key.table_name)).toMatch(/\buuidv7\(/);
  }
  const primaryKeys = await query(
    `SELECT k.table_name, k.column_name
     FROM information_schema.table_constraints c
     JOIN information_schema.key_column_usage k USING (constraint_catalog, constraint_schema, constraint_name)
     WHERE c.table_schema = 'public' AND c.constraint_type = 'PRIMARY KEY' AND c.table_name = ANY($1)
     ORDER BY k.table_name, k.ordinal_position`,
    [[...uuidKeys, "session"]],
  );
  expect(primaryKeys).toEqual([...uuidKeys, "session"].sort().map((table_name) => ({ table_name, column_name: "id" })));
  const columns = await query(
    `SELECT c.relname AS table_name, a.attname AS column_name,
            format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END AS definition
     FROM pg_catalog.pg_attribute a
     JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = ANY($1) AND a.attnum > 0 AND NOT a.attisdropped`,
    [TABLES],
  );
  const requiredTime = "timestamp with time zone NOT NULL";
  const timestamps = { created_at: requiredTime, updated_at: requiredTime };
  const expectedColumns = {
    user: {
      id: "uuid NOT NULL",
      display_name: "text NOT NULL",
      avatar_url: "text",
      email: "text",
      timezone: "text NOT NULL",
      deletion_requested_at: "timestamp with time zone",
      ...timestamps,
    },
    auth_identity: {
      id: "uuid NOT NULL",
      user_id: "uuid NOT NULL",
      provider: "text NOT NULL",
      provider_user_id: "text NOT NULL",
      email: "text",
      email_verified: "boolean NOT NULL",
      ...timestamps,
    },
    session: {
      id: "text NOT NULL",
      user_id: "uuid NOT NULL",
      kind: "text NOT NULL",
      expires_at: requiredTime,
      last_seen_at: requiredTime,
      user_agent: "text",
      ip: "inet",
      ...timestamps,
    },
    consent: {
      id: "uuid NOT NULL",
      user_id: "uuid NOT NULL",
      kind: "text NOT NULL",
      document_version: "text NOT NULL",
      accepted_at: requiredTime,
      ip: "inet",
      user_agent: "text",
    },
    workspace: {
      id: "uuid NOT NULL",
      name: "text NOT NULL",
      plan: "text NOT NULL",
      default_currency: "character(3) NOT NULL",
      default_timezone: "text NOT NULL",
      late_cancel_window_hours: "integer NOT NULL",
      late_cancel_charge_pct: "integer NOT NULL",
      no_show_charge_pct: "integer NOT NULL",
      deletion_scheduled_at: "timestamp with time zone",
      ...timestamps,
    },
    workspace_member: {
      workspace_id: "uuid NOT NULL",
      user_id: "uuid NOT NULL",
      role: "text NOT NULL",
      ical_token_hash: "text",
      ical_anonymized: "boolean NOT NULL",
      ...timestamps,
    },
    product_event: {
      id: "uuid NOT NULL",
      workspace_id: "uuid",
      user_id: "uuid NOT NULL",
      name: "text NOT NULL",
      props: "jsonb NOT NULL",
      occurred_at: requiredTime,
    },
  };
  for (const [table, expected] of Object.entries(expectedColumns)) {
    const actual = Object.fromEntries(
      columns.filter((row) => row.table_name === table).map((row) => [row.column_name, row.definition]),
    );
    expect(actual, table).toMatchObject(expected);
  }
  const timestampDefaults = await query(
    `SELECT table_name, column_name, column_default
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ANY($1) AND column_name IN ('created_at', 'updated_at')`,
    [TABLES],
  );
  for (const [table, expected] of Object.entries(expectedColumns)) {
    if (!("updated_at" in expected)) continue;
    for (const column of ["created_at", "updated_at"]) {
      expect(timestampDefaults, `${table}.${column}`).toContainEqual({
        table_name: table,
        column_name: column,
        column_default: "now()",
      });
    }
  }

  const [user] = await query(
    `INSERT INTO "user" (display_name, timezone) VALUES ('Тест миграции', 'Europe/Samara') RETURNING id, email`,
  );
  expect(user?.id).toEqual(expect.any(String));
  expect(user?.email).toBeNull();
  const identity = `INSERT INTO auth_identity (user_id, provider, provider_user_id, email, email_verified)
                    VALUES ($1, $2, $3, 'migration@example.test', false)`;
  await query(identity, [user?.id, "yandex", "migration-account"]);
  await query(identity, [user?.id, "vk", "migration-account"]);
  await expect(query(identity, [user?.id, "yandex", "migration-account"])).rejects.toMatchObject({ code: "23505" });
  await expect(query(identity, [user?.id, "invalid-provider", "another-account"])).rejects.toMatchObject({
    code: "23514",
  });
  await expect(query(identity, [randomUUID(), "vk", "orphan-account"])).rejects.toMatchObject({ code: "23503" });

  const consent = `INSERT INTO consent (user_id, kind, document_version, accepted_at, ip, user_agent)
                   VALUES ($1, $2, 'v1', $3, '192.0.2.1', 'API test')`;
  await query(consent, [user?.id, "pd_processing", NOW]);
  await query(consent, [user?.id, "terms", NOW]);
  await expect(query(consent, [user?.id, "invalid-consent", NOW])).rejects.toMatchObject({ code: "23514" });
  await expect(query(consent, [randomUUID(), "terms", NOW])).rejects.toMatchObject({ code: "23503" });

  const session = `INSERT INTO session (id, user_id, kind, expires_at, last_seen_at) VALUES ($1, $2, $3, $4, $5)`;
  const hash = "a".repeat(64);
  await expect(query(session, [hash, user?.id, "invalid-kind", afterDays(90), NOW])).rejects.toMatchObject({
    constraint: "session_kind_check",
  });
  await expect(query(session, ["raw-token", user?.id, "cookie", afterDays(90), NOW])).rejects.toMatchObject({
    constraint: "session_id_check",
  });
  await expect(query(session, [hash, randomUUID(), "cookie", afterDays(90), NOW])).rejects.toMatchObject({
    code: "23503",
  });

  const workspace = await addWorkspace(String(user?.id), "Тест ограничений");
  await expect(query("UPDATE workspace SET plan = 'invalid-plan' WHERE id = $1", [workspace.id])).rejects.toMatchObject(
    {
      constraint: "workspace_plan_check",
    },
  );
  await expect(
    query("UPDATE workspace_member SET role = 'invalid-role' WHERE workspace_id = $1", [workspace.id]),
  ).rejects.toMatchObject({ constraint: "workspace_member_role_check" });
  expect(
    await query(
      `SELECT late_cancel_window_hours, late_cancel_charge_pct, no_show_charge_pct FROM workspace WHERE id = $1`,
      [workspace.id],
    ),
  ).toEqual([{ late_cancel_window_hours: 24, late_cancel_charge_pct: 100, no_show_charge_pct: 100 }]);
  expect(
    await query("SELECT ical_anonymized FROM workspace_member WHERE workspace_id = $1 AND user_id = $2", [
      workspace.id,
      user?.id,
    ]),
  ).toEqual([{ ical_anonymized: true }]);
  await expect(
    query("INSERT INTO workspace_member (workspace_id, user_id, role) VALUES ($1, $2, 'owner')", [
      workspace.id,
      user?.id,
    ]),
  ).rejects.toMatchObject({ code: "23505" });
  await expect(addWorkspace(String(user?.id), "Второй кабинет владельца")).rejects.toMatchObject({
    code: "23505",
    constraint: "workspace_member_owner_user_id_idx",
  });
  for (const plan of ["free", "pro"]) {
    await query("UPDATE workspace SET plan = $2 WHERE id = $1", [workspace.id, plan]);
  }
  const membership = "INSERT INTO workspace_member (workspace_id, user_id, role) VALUES ($1, $2, 'owner')";
  const { userId: userWithoutWorkspace } = await issueSession("bearer");
  await expect(query(membership, [randomUUID(), userWithoutWorkspace])).rejects.toMatchObject({ code: "23503" });
  await expect(query(membership, [workspace.id, randomUUID()])).rejects.toMatchObject({ code: "23503" });
  expect(
    await query(
      `SELECT k.column_name FROM information_schema.table_constraints c
       JOIN information_schema.key_column_usage k USING (constraint_catalog, constraint_schema, constraint_name)
       WHERE c.table_schema = 'public' AND c.table_name = 'workspace_member' AND c.constraint_type = 'PRIMARY KEY'
       ORDER BY k.ordinal_position`,
    ),
  ).toEqual([{ column_name: "workspace_id" }, { column_name: "user_id" }]);

  expect(
    await query(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'product_event'
         AND column_name IN ('workspace_id', 'user_id', 'name', 'props', 'occurred_at')`,
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ column_name: "workspace_id", data_type: "uuid", is_nullable: "YES" }),
      expect.objectContaining({ column_name: "user_id", data_type: "uuid" }),
      expect.objectContaining({ column_name: "name", data_type: "text" }),
      expect.objectContaining({ column_name: "props", data_type: "jsonb" }),
      expect.objectContaining({ column_name: "occurred_at", data_type: "timestamp with time zone" }),
    ]),
  );
  const productEvent = `INSERT INTO product_event (workspace_id, user_id, name, props, occurred_at)
                        VALUES ($1, $2, $3, '{}', $4)`;
  for (const name of [
    "login",
    "lesson_opened",
    "next_lesson_opened",
    "template_copied",
    "messenger_opened",
    "pwa_installed",
  ]) {
    await query(productEvent, [workspace.id, user?.id, name, NOW]);
    // SH-017. Вход возможен до создания кабинета. Для остальных событий кабинет обязателен.
    if (name === "login") await query(productEvent, [null, user?.id, name, NOW]);
    else await expect(query(productEvent, [null, user?.id, name, NOW])).rejects.toMatchObject({ code: "23514" });
  }
  await expect(query(productEvent, [workspace.id, user?.id, "not_a_product_event", NOW])).rejects.toMatchObject({
    code: "23514",
  });
  await expect(query(productEvent, [randomUUID(), user?.id, "lesson_opened", NOW])).rejects.toMatchObject({
    code: "23503",
  });
  await expect(query(productEvent, [workspace.id, randomUUID(), "lesson_opened", NOW])).rejects.toMatchObject({
    code: "23503",
  });
});

it("[SH-016 AC-2] без токена, с неизвестным и с истёкшим токеном GET /me возвращает 401", async () => {
  expectProblem(await testApp().client.GET(ME), 401, "unauthenticated");
  const unknownToken = randomBytes(32).toString("base64url");
  expectProblem(await testApp().client.GET(ME, { headers: bearerHeaders(unknownToken) }), 401, "unauthenticated");

  await setClock();
  const { token } = await issueSession("bearer");
  const authenticated = { headers: bearerHeaders(token) };
  expect((await testApp().client.GET(ME, authenticated)).response.status).toBe(200);
  await setClock(afterDays(91));
  expectProblem(await testApp().client.GET(ME, authenticated), 401, "unauthenticated");
});

it("[SH-016 AC-3] cookie и Bearer открывают сессию, в БД остаётся только SHA-256 токена", async () => {
  await setClock();
  const cookie = await issueSession("cookie");
  const bearer = await issueSession("bearer");
  expectPersistentCookie(cookie.cookie, NOW);
  expect(cookie.cookie?.split(";")[0]).toBe(`sh_session=${encodeURIComponent(cookie.token)}`);

  for (const [session, headers] of [
    [cookie, cookieHeaders(cookie.token)],
    [bearer, bearerHeaders(bearer.token)],
  ] as const) {
    const { data, response } = await testApp().client.GET(ME, { headers });
    expect(response.status).toBe(200);
    expect(data).toMatchObject({ id: session.userId });

    const hash = createHash("sha256").update(session.token).digest("hex");
    const rows = await query("SELECT id, expires_at, to_jsonb(session) AS record FROM session WHERE user_id = $1", [
      session.userId,
    ]);
    expect(rows).toEqual([{ id: expect.anything(), expires_at: afterDays(90), record: expect.any(Object) }]);
    const storedId = rows[0]?.id;
    expect(Buffer.isBuffer(storedId) ? storedId.toString("hex") : storedId).toBe(hash);
    expect(JSON.stringify(rows[0]?.record)).not.toContain(session.token);
  }
});

it("[SH-016 AC-4] при остатке 44 дня сессия и cookie продлеваются на 90 дней, при 46 днях срок прежний", async () => {
  await setClock();
  const { token, userId } = await issueSession("cookie");
  const bearer = await issueSession("bearer");
  const authenticated = { headers: cookieHeaders(token) };
  const originalExpiry = afterDays(90);

  await setClock(afterDays(44));
  const unchanged = (await testApp().client.GET(ME, authenticated)).response;
  expect(unchanged.status).toBe(200);
  expect(sessionCookie(unchanged)).toBeUndefined();
  expect(await sessionExpirations(userId)).toEqual([{ expires_at: originalExpiry }]);
  const unchangedBearer = await testApp().client.GET(ME, { headers: bearerHeaders(bearer.token) });
  expect(unchangedBearer.response.status).toBe(200);
  expect(await sessionExpirations(bearer.userId)).toEqual([{ expires_at: originalExpiry }]);

  const renewalTime = afterDays(46);
  await setClock(renewalTime);
  const renewed = (await testApp().client.GET(ME, authenticated)).response;
  expect(renewed.status).toBe(200);
  expectPersistentCookie(sessionCookie(renewed), renewalTime);
  expect(sessionCookie(renewed)?.split(";")[0]).toBe(`sh_session=${token}`);
  expect(await sessionExpirations(userId)).toEqual([{ expires_at: afterDays(90, renewalTime) }]);
  const renewedBearer = await testApp().client.GET(ME, { headers: bearerHeaders(bearer.token) });
  expect(renewedBearer.response.status).toBe(200);
  expect(sessionCookie(renewedBearer.response)).toBeUndefined();
  expect(await sessionExpirations(bearer.userId)).toEqual([{ expires_at: afterDays(90, renewalTime) }]);

  await setClock(afterDays(1, renewalTime));
  const retried = (await testApp().client.GET(ME, authenticated)).response;
  expect(retried.status).toBe(200);
  expect(sessionCookie(retried)).toContain(`sh_session=${token}`);
  expect(sessionCookie(retried)).toMatch(/;\s*Max-Age=7689600(?:;|$)/i);
  expect(await sessionExpirations(userId)).toEqual([{ expires_at: afterDays(90, renewalTime) }]);
});

it("[SH-016 AC-5] POST с cookie требует свой Origin, а с Bearer проходит без него", async () => {
  await setClock();
  const cookie = await issueSession("cookie");
  expectProblem(await testApp().client.POST(LOGOUT, { headers: cookieHeaders(cookie.token) }), 403, "origin_mismatch");
  const foreignOrigin = new Headers(cookieHeaders(cookie.token));
  foreignOrigin.set("origin", "https://foreign.example");
  expectProblem(await testApp().client.POST(LOGOUT, { headers: foreignOrigin }), 403, "origin_mismatch");
  expect((await testApp().client.GET(ME, { headers: cookieHeaders(cookie.token) })).response.status).toBe(200);

  const bearer = await issueSession("bearer");
  expect((await testApp().client.POST(LOGOUT, { headers: bearerHeaders(bearer.token) })).response.status).toBe(204);
  const secondBearer = await issueSession("bearer");
  const bearerWithOrigin = new Headers(bearerHeaders(secondBearer.token));
  bearerWithOrigin.set("origin", "https://foreign.example");
  expect((await testApp().client.POST(LOGOUT, { headers: bearerWithOrigin })).response.status).toBe(204);
});

it("[SH-016 AC-6] GET /me возвращает профиль и только кабинеты текущего пользователя с его ролью", async () => {
  await setClock();
  const { token, userId } = await issueSession("bearer");
  const { userId: otherUserId } = await issueSession("bearer");
  const profile = {
    id: userId,
    displayName: "Анна Тестова",
    avatarUrl: "https://example.test/avatar.png",
    timezone: "Europe/Samara",
  };
  await query('UPDATE "user" SET display_name = $2, avatar_url = $3, timezone = $4 WHERE id = $1', [
    userId,
    profile.displayName,
    profile.avatarUrl,
    profile.timezone,
  ]);
  const workspace = await addWorkspace(userId, "Кабинет Анны");
  await addWorkspace(otherUserId, "Чужой кабинет");

  const { data, response } = await testApp().client.GET(ME, { headers: bearerHeaders(token) });
  expect(response.status).toBe(200);
  expect(data).toMatchObject({ ...profile, workspaces: [workspace] });
});

it("[SH-016 AC-7] logout удаляет текущую сессию, logout-all удаляет остальные сессии пользователя", async () => {
  await setClock();
  const current = await issueSession("cookie");
  const next = await issueSession("bearer", current.userId);
  const another = await issueSession("bearer", current.userId);
  const otherUser = await issueSession("bearer");

  const headers = new Headers(cookieHeaders(current.token));
  headers.set("origin", new URL(testApp().baseUrl).origin);
  const logout = (await testApp().client.POST(LOGOUT, { headers })).response;
  expect(logout.status).toBe(204);
  const cleared = sessionCookie(logout) ?? "";
  expect(cleared).toMatch(/^sh_session=(?:;|$)/);
  const maxAge = /;\s*Max-Age=(-?\d+)(?:;|$)/i.exec(cleared)?.[1];
  if (maxAge !== undefined) {
    expect(Number(maxAge)).toBeLessThanOrEqual(0);
  } else {
    const expires = /;\s*Expires=([^;]+)/i.exec(cleared)?.[1];
    expect(Date.parse(expires ?? "")).toBeLessThan(Date.now());
  }
  expectProblem(await testApp().client.GET(ME, { headers: cookieHeaders(current.token) }), 401, "unauthenticated");
  expect(await sessionExpirations(current.userId)).toHaveLength(2);
  expect((await testApp().client.GET(ME, { headers: bearerHeaders(another.token) })).response.status).toBe(200);

  const logoutAll = (await testApp().client.POST(LOGOUT_ALL, { headers: bearerHeaders(next.token) })).response;
  expect(logoutAll.status).toBe(204);
  expect(await sessionExpirations(current.userId)).toEqual([]);
  for (const { token } of [next, another]) {
    expectProblem(await testApp().client.GET(ME, { headers: bearerHeaders(token) }), 401, "unauthenticated");
  }
  expect((await testApp().client.GET(ME, { headers: bearerHeaders(otherUser.token) })).response.status).toBe(200);
});
