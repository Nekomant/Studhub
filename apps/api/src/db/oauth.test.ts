import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAccountsRepository } from "../modules/accounts/index.ts";
import { createLogger } from "../platform/logger/index.ts";
import { runMigrations } from "./migrate.ts";

const url = new URL(process.env.TEST_DATABASE_URL ?? "postgres://studhub:change-me-local@localhost:5432/studhub_test");
const database = `oauth_${randomBytes(8).toString("hex")}_test`;
url.pathname = "/postgres";
const admin = new pg.Client({ connectionString: url.toString() });
url.pathname = `/${database}`;
const db = new pg.Client({ connectionString: url.toString() });
const accounts = createAccountsRepository(url.toString(), createLogger({ level: "silent" }));

const versions = { pd_processing: "pd-2", terms: "terms-1" };
const profile = {
  provider: "yandex" as const,
  providerUserId: "123",
  displayName: "Преподаватель",
  email: "teacher@example.org",
  emailVerified: true,
};

function session() {
  const createdAt = new Date();
  return {
    id: randomBytes(32).toString("hex"),
    kind: "cookie" as const,
    createdAt,
    expiresAt: new Date(createdAt.getTime() + 90 * 86400000),
  };
}

describe("Вход через провайдера в PostgreSQL", () => {
  beforeAll(async () => {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${database}`);
    await runMigrations(url.toString());
    await db.connect();
  });
  beforeEach(async () => {
    await db.query('TRUNCATE "user", workspace CASCADE');
  });
  afterAll(async () => {
    await accounts.close();
    await db.end();
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.end();
  });

  it("[SH-017 AC-2] при первом входе создаёт пользователя, способ входа и сессию до согласий", async () => {
    const current = session();
    const { userId, needsConsent } = await accounts.login(profile, current, versions);
    expect(needsConsent).toBe(true);
    expect((await db.query('SELECT id, display_name, email FROM "user"')).rows).toEqual([
      { id: userId, display_name: profile.displayName, email: profile.email },
    ]);
    expect(
      (await db.query("SELECT user_id, provider, provider_user_id, email, email_verified FROM auth_identity")).rows,
    ).toEqual([
      { user_id: userId, provider: "yandex", provider_user_id: "123", email: profile.email, email_verified: true },
    ]);
    expect(await accounts.findLiveSession(current.id, "cookie", current.createdAt)).toEqual({
      userId,
      sessionId: current.id,
    });
  });

  it("[SH-017 AC-2] ошибка записи сессии отменяет регистрацию", async () => {
    const current = session();
    await accounts.login(profile, current, versions);
    await expect(
      accounts.login({ ...profile, providerUserId: "456", email: null }, current, versions),
    ).rejects.toThrow();
    for (const table of ['"user"', "auth_identity", "session", "product_event"]) {
      expect((await db.query(`SELECT id FROM ${table}`)).rows).toHaveLength(1);
    }
  });

  it("[SH-017 AC-3] при повторном входе учитывает обе версии согласий и сохраняет пользователя без email", async () => {
    const { userId } = await accounts.login(profile, session(), versions);
    await db.query(
      `INSERT INTO consent(user_id, kind, document_version, accepted_at) VALUES
       ($1,'terms','terms-1',now()), ($1,'terms','terms-1',now()), ($1,'pd_processing','pd-1',now())`,
      [userId],
    );
    const changed = { ...profile, email: null, emailVerified: false };
    expect(await accounts.login(changed, session(), versions)).toEqual({ userId, needsConsent: true });
    await db.query(
      "INSERT INTO consent(user_id,kind,document_version,accepted_at) VALUES ($1,'pd_processing','pd-2',now())",
      [userId],
    );
    expect(await accounts.login(changed, session(), versions)).toEqual({ userId, needsConsent: false });
    expect((await db.query('SELECT id FROM "user"')).rows).toEqual([{ id: userId }]);
    expect((await db.query("SELECT user_id FROM session")).rows).toEqual(Array(3).fill({ user_id: userId }));
  });

  it("[SH-017 AC-3] два одновременных входа без почты создают одну учётную запись", async () => {
    const login = () => accounts.login({ ...profile, email: null, emailVerified: false }, session(), versions);
    const [one, two] = await Promise.all([login(), login()]);
    expect(one.userId).toBe(two.userId);
    expect((await db.query('SELECT id FROM "user"')).rows).toEqual([{ id: one.userId }]);
    expect((await db.query("SELECT user_id FROM session")).rows).toHaveLength(2);
  });

  it("[SH-017 AC-4] два провайдера с подтверждённым адресом привязываются к одному пользователю даже при гонке", async () => {
    const [first, second] = await Promise.all([
      accounts.login(profile, session(), versions),
      accounts.login({ ...profile, provider: "vk" }, session(), versions),
    ]);
    expect(second.userId).toBe(first.userId);
    expect((await db.query("SELECT user_id FROM auth_identity")).rows).toEqual(
      Array(2).fill({ user_id: first.userId }),
    );
    const third = await accounts.login(
      { ...profile, providerUserId: "other", emailVerified: false },
      session(),
      versions,
    );
    expect(third.userId).not.toBe(first.userId);
  });

  it("[SH-017 AC-4] неподтверждённая почта при регистрации не даёт доступа к будущему аккаунту владельца адреса", async () => {
    const first = await accounts.login({ ...profile, emailVerified: false }, session(), versions);
    expect((await db.query('SELECT email FROM "user"')).rows).toEqual([{ email: null }]);
    const second = await accounts.login({ ...profile, provider: "vk" }, session(), versions);
    expect(second.userId).not.toBe(first.userId);
  });

  it("[SH-017 AC-7] пишет login без ПДн и указывает кабинет, как только он появился", async () => {
    const { userId } = await accounts.login(profile, session(), versions);
    const events = async () => (await db.query("SELECT name, user_id, workspace_id, props FROM product_event")).rows;
    const event = { name: "login", user_id: userId, workspace_id: null, props: {} };
    expect(await events()).toEqual([event]);
    await expect(
      db.query("INSERT INTO product_event(user_id,name,occurred_at) VALUES ($1,'lesson_opened',now())", [userId]),
    ).rejects.toMatchObject({ code: "23514" });
    const { rows } = await db.query(
      "INSERT INTO workspace(name,plan,default_currency,default_timezone) VALUES ('Кабинет','beta','RUB','UTC') RETURNING id",
    );
    const workspaceId = rows[0].id;
    await db.query("INSERT INTO workspace_member(user_id,workspace_id,role) VALUES ($1,$2,'owner')", [
      userId,
      workspaceId,
    ]);
    await accounts.login(profile, session(), versions);
    expect(await events()).toEqual(expect.arrayContaining([event, { ...event, workspace_id: workspaceId }]));
  });
});
