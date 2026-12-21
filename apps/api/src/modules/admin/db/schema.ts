import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "../../accounts/index.ts";
import { staffRoles } from "../domain/staff.ts";

export const platformStaff = pgTable(
  "platform_staff",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id),
    role: text("role", { enum: staffRoles }).notNull(),
    totpSecretEncrypted: text("totp_secret_encrypted").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (t) => [check("platform_staff_role_check", sql`${t.role} IN ('superadmin', 'support')`)],
);
