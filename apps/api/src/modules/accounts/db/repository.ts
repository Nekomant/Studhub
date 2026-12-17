import { and, eq, gt, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import type { Logger } from "../../../platform/logger/index.ts";
import { consents, identities, productEvents, sessions, users, workspaceMembers, workspaces } from "./schema.ts";

export type SessionKind = "cookie" | "bearer";
export type SessionContext = { sessionId: string; userId: string };
type LoginProfile = {
  provider: "yandex" | "vk" | "test";
  providerUserId: string;
  displayName: string;
  email: string | null;
  emailVerified: boolean;
};
type DocumentVersions = { pd_processing: string; terms: string };
type NewSession = { id: string; kind: SessionKind; createdAt: Date; expiresAt: Date };

export function createAccountsRepository(databaseUrl: string, logger: Logger) {
  const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 2000 });
  pool.on("error", () => logger.warn("Ошибка соединения с БД пользователей"));
  const db = drizzle(pool);

  type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

  async function resolveUser(tx: Transaction, profile: LoginProfile, now: Date) {
    const { provider, providerUserId, email, emailVerified, displayName } = profile;
    // Блокировки до конца транзакции. Всегда сначала способ входа, затем подтверждённая почта.
    const identityKey = `${provider}:${providerUserId}`;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(1, hashtext(${identityKey}))`);
    const [existing] = await tx
      .select({ userId: identities.userId })
      .from(identities)
      .where(and(eq(identities.provider, provider), eq(identities.providerUserId, providerUserId)));
    if (existing) return existing.userId;

    const verifiedEmail = emailVerified && email ? email : null;
    let userId: string | undefined;
    if (verifiedEmail) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(2, hashtext(${verifiedEmail}))`);
      // У владельца адрес также должен быть подтверждён. При неоднозначности не связываем аккаунты.
      const matches = await tx
        .selectDistinct({ id: users.id })
        .from(users)
        .innerJoin(identities, eq(identities.userId, users.id))
        .where(
          and(eq(users.email, verifiedEmail), eq(identities.email, verifiedEmail), eq(identities.emailVerified, true)),
        )
        .limit(2);
      if (matches.length === 1) userId = matches[0]?.id;
    }
    if (!userId) {
      const [user] = await tx
        .insert(users)
        .values({ displayName, email: verifiedEmail, timezone: "UTC", createdAt: now, updatedAt: now })
        .returning({ id: users.id });
      if (!user) throw new Error("Не удалось создать пользователя");
      userId = user.id;
    }
    await tx
      .insert(identities)
      .values({ userId, provider, providerUserId, email, emailVerified, createdAt: now, updatedAt: now });
    return userId;
  }

  function liveSession(id: string, kind: SessionKind, now: Date) {
    return and(eq(sessions.id, id), eq(sessions.kind, kind), gt(sessions.expiresAt, now));
  }

  return {
    close: () => pool.end(),
    async login(profile: LoginProfile, session: NewSession, versions: DocumentVersions) {
      return db.transaction(async (tx) => {
        const userId = await resolveUser(tx, profile, session.createdAt);
        await tx
          .insert(sessions)
          .values({ ...session, userId, lastSeenAt: session.createdAt, updatedAt: session.createdAt });
        const accepted = await tx
          .selectDistinct({ kind: consents.kind })
          .from(consents)
          .where(
            and(
              eq(consents.userId, userId),
              or(
                and(eq(consents.kind, "pd_processing"), eq(consents.documentVersion, versions.pd_processing)),
                and(eq(consents.kind, "terms"), eq(consents.documentVersion, versions.terms)),
              ),
            ),
          );
        const [owner] = await tx
          .select({ workspaceId: workspaceMembers.workspaceId })
          .from(workspaceMembers)
          .where(and(eq(workspaceMembers.userId, userId), eq(workspaceMembers.role, "owner")));
        await tx
          .insert(productEvents)
          .values({ userId, workspaceId: owner?.workspaceId ?? null, name: "login", occurredAt: session.createdAt });
        return { userId, needsConsent: accepted.length !== 2 };
      });
    },
    async insertSession(userId: string, session: NewSession) {
      await db
        .insert(sessions)
        .values({ ...session, userId, lastSeenAt: session.createdAt, updatedAt: session.createdAt });
      return userId;
    },
    async insertTestUserWithSession(session: NewSession) {
      return db.transaction(async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({
            displayName: "Тестовый пользователь",
            timezone: "UTC",
            createdAt: session.createdAt,
            updatedAt: session.createdAt,
          })
          .returning({ id: users.id });
        if (!user) throw new Error("Не удалось создать тестового пользователя");
        await tx
          .insert(sessions)
          .values({ ...session, userId: user.id, lastSeenAt: session.createdAt, updatedAt: session.createdAt });
        return user.id;
      });
    },
    async findLiveSession(id: string, kind: SessionKind, now: Date) {
      const [row] = await db
        .select({ sessionId: sessions.id, userId: sessions.userId })
        .from(sessions)
        .where(liveSession(id, kind, now));
      return row;
    },
    async touchSession(id: string, kind: SessionKind, now: Date, threshold: Date, newExpiry: Date) {
      const cutoff = threshold.toISOString();
      const [session] = await db
        .update(sessions)
        .set({
          lastSeenAt: sql`greatest(${sessions.lastSeenAt}, ${now.toISOString()}::timestamptz)`,
          updatedAt: sql`greatest(${sessions.updatedAt}, ${now.toISOString()}::timestamptz)`,
          expiresAt: sql`case when ${sessions.expiresAt} < ${cutoff}::timestamptz then ${newExpiry.toISOString()}::timestamptz else ${sessions.expiresAt} end`,
        })
        .where(liveSession(id, kind, now))
        .returning({
          userId: sessions.userId,
          sessionId: sessions.id,
          createdAt: sessions.createdAt,
          expiresAt: sessions.expiresAt,
        });
      return session;
    },
    async profile(ctx: SessionContext) {
      const [profile] = await db
        .select({
          id: users.id,
          displayName: users.displayName,
          avatarUrl: users.avatarUrl,
          timezone: users.timezone,
        })
        .from(users)
        .where(eq(users.id, ctx.userId));
      if (!profile) return undefined;
      const memberships = await db
        .select({ id: workspaces.id, name: workspaces.name, role: workspaceMembers.role })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
        .where(eq(workspaceMembers.userId, ctx.userId))
        .orderBy(workspaces.id);
      return { ...profile, workspaces: memberships };
    },
    async logout(ctx: SessionContext) {
      await db.delete(sessions).where(and(eq(sessions.id, ctx.sessionId), eq(sessions.userId, ctx.userId)));
    },
    async logoutAll(ctx: SessionContext) {
      await db.delete(sessions).where(eq(sessions.userId, ctx.userId));
    },
  };
}

export type AccountsRepository = ReturnType<typeof createAccountsRepository>;
