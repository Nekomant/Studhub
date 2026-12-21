import { and, eq, gt, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import type { Logger } from "../../../platform/logger/index.ts";
import { identities, users } from "../../accounts/index.ts";
import type { StaffRole } from "../domain/staff.ts";
import { matchesCode } from "../domain/totp.ts";
import { adminSessions, platformStaff } from "./schema.ts";

export function createStaffRepository(databaseUrl: string, logger: Logger) {
  const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 2000 });
  pool.on("error", () => logger.warn("Ошибка соединения с БД сотрудников"));
  const db = drizzle(pool);
  return {
    close: () => pool.end(),
    async begin(provider: string, providerUserId: string, pendingHash: string, pendingUntil: Date) {
      const [row] = await db
        .update(platformStaff)
        .set({ pendingHash, pendingUntil })
        .from(identities)
        .where(
          and(
            eq(identities.provider, provider),
            eq(identities.providerUserId, providerUserId),
            eq(platformStaff.userId, identities.userId),
            isNull(platformStaff.disabledAt),
          ),
        )
        .returning({ userId: platformStaff.userId });
      return !!row;
    },
    async verify(
      key: string,
      code: string,
      now: Date,
      request: { userId: string } | { pendingHash: string; id: string; expiresAt: Date },
    ) {
      return db.transaction(async (tx) => {
        // Вход и подтверждение команды расходуют один общий код. Блокируем строку до записи сессии.
        const [row] = await tx
          .select()
          .from(platformStaff)
          .where(
            "userId" in request
              ? eq(platformStaff.userId, request.userId)
              : eq(platformStaff.pendingHash, request.pendingHash),
          )
          .for("update");
        if (!row) return "invalid";
        if (row.disabledAt) return "disabled";
        if ("pendingHash" in request && (!row.pendingUntil || row.pendingUntil <= now)) return "invalid";
        const step = Math.floor(now.getTime() / 30000);
        const attempts = row.attemptStep === step ? row.attempts : 0;
        if ((row.lastStep !== null && row.lastStep >= step) || attempts >= 5) return "invalid";
        const owner = eq(platformStaff.userId, row.userId);
        if (!matchesCode(key, row.userId, row.totpSecretEncrypted, step, code)) {
          await tx
            .update(platformStaff)
            .set({ attemptStep: step, attempts: attempts + 1 })
            .where(owner);
          return "invalid";
        }
        await tx
          .update(platformStaff)
          .set({ lastStep: step, ...("pendingHash" in request ? { pendingHash: null, pendingUntil: null } : {}) })
          .where(owner);
        if ("pendingHash" in request)
          await tx.insert(adminSessions).values({ id: request.id, userId: row.userId, expiresAt: request.expiresAt });
        return "ok";
      });
    },
    async session(id: string, now: Date) {
      const [row] = await db
        .select({ userId: adminSessions.userId })
        .from(adminSessions)
        .where(and(eq(adminSessions.id, id), gt(adminSessions.expiresAt, now)));
      return row;
    },
    async revoke(id: string) {
      await db.delete(adminSessions).where(eq(adminSessions.id, id));
    },
    async active(userId: string) {
      const [staff] = await db
        .select({ userId: platformStaff.userId, role: platformStaff.role })
        .from(platformStaff)
        .where(and(eq(platformStaff.userId, userId), isNull(platformStaff.disabledAt)));
      return staff;
    },
    async insertTestStaff(role: StaffRole, createdAt: Date) {
      return db.transaction(async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({ displayName: "Тестовый сотрудник", timezone: "UTC", createdAt, updatedAt: createdAt })
          .returning({ id: users.id });
        if (!user) throw new Error("Не удалось создать тестового сотрудника");
        await tx.insert(platformStaff).values({ userId: user.id, role, createdAt, totpSecretEncrypted: "test-only" });
        return user.id;
      });
    },
  };
}
export type StaffRepository = ReturnType<typeof createStaffRepository>;
