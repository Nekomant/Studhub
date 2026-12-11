import { and, eq, gt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import type { Logger } from "../../../platform/logger/index.ts";
import { sessions, users, workspaceMembers, workspaces } from "./schema.ts";

export type SessionKind = "cookie" | "bearer";
export type SessionContext = { sessionId: string; userId: string };
type NewSession = { id: string; kind: SessionKind; createdAt: Date; expiresAt: Date };

export function createAccountsRepository(databaseUrl: string, logger: Logger) {
  const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 2000 });
  pool.on("error", () => logger.warn("Ошибка соединения с БД пользователей"));
  const db = drizzle(pool);

  function liveSession(id: string, kind: SessionKind, now: Date) {
    return and(eq(sessions.id, id), eq(sessions.kind, kind), gt(sessions.expiresAt, now));
  }

  return {
    close: () => pool.end(),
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
      // PostgreSQL 18 возвращает старый срок из той же строки, которую обновил запрос.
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
          renewed: sql<boolean>`old.expires_at < ${cutoff}::timestamptz`,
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
