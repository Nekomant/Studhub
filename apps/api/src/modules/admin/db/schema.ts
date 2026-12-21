import { sql } from "drizzle-orm";
import { bigint, check, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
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
    pendingHash: text("pending_hash").unique(),
    pendingUntil: timestamp("pending_until", { withTimezone: true }),
    lastStep: bigint("last_step", { mode: "number" }),
    attemptStep: bigint("attempt_step", { mode: "number" }),
    attempts: integer("attempts").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (t) => [check("platform_staff_role_check", sql`${t.role} IN ('superadmin', 'support')`)],
);

export const adminSessions = pgTable(
  "admin_session",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => platformStaff.userId, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [check("admin_session_hash", sql`${t.id} ~ '^[0-9a-f]{64}$'`)],
);
