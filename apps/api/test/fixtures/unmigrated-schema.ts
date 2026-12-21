// Фикстура для проверки db:check: таблицы нет ни в одной миграции, поэтому генерация должна создать новый файл.
import { pgTable, uuid } from "drizzle-orm/pg-core";

// Сохраняем таблицы из текущих миграций, чтобы Drizzle увидел только добавление новой таблицы.
export * from "../../src/modules/accounts/db/schema.ts";
export * from "../../src/modules/admin/db/schema.ts";
export * from "../../src/modules/students/db/schema.ts";

export const unmigratedProbe = pgTable("unmigrated_probe", {
  id: uuid("id").primaryKey(),
});
