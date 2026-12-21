import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import type { Logger } from "../../../platform/logger/index.ts";
import { users } from "../../accounts/index.ts";
import type { StaffRole } from "../domain/staff.ts";
import { platformStaff } from "./schema.ts";

export function createStaffRepository(databaseUrl: string, logger: Logger) {
  const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 2000 });
  pool.on("error", () => logger.warn("Ошибка соединения с БД сотрудников"));
  const db = drizzle(pool);
  return {
    close: () => pool.end(),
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
        // В тестовом режиме входа по TOTP нет, настоящего секрета у фикстуры нет.
        await tx.insert(platformStaff).values({ userId: user.id, role, createdAt, totpSecretEncrypted: "test-only" });
        return user.id;
      });
    },
  };
}
export type StaffRepository = ReturnType<typeof createStaffRepository>;
