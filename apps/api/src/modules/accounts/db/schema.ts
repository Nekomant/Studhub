import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  index,
  inet,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => uuid("id").default(sql`uuidv7()`).primaryKey();
const instant = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => instant("created_at").defaultNow().notNull();
const updatedAt = () => instant("updated_at").defaultNow().notNull();

export const users = pgTable("user", {
  id: id(),
  displayName: text("display_name").notNull(),
  avatarUrl: text("avatar_url"),
  email: text("email"),
  timezone: text("timezone").notNull(),
  deletionRequestedAt: instant("deletion_requested_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

const userId = () =>
  uuid("user_id")
    .notNull()
    .references(() => users.id);

export const identities = pgTable(
  "auth_identity",
  {
    id: id(),
    userId: userId(),
    provider: text("provider").notNull(),
    providerUserId: text("provider_user_id").notNull(),
    email: text("email"),
    emailVerified: boolean("email_verified").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique().on(t.provider, t.providerUserId),
    check("auth_identity_provider_check", sql`${t.provider} IN ('yandex', 'vk', 'test')`),
  ],
);

export const sessions = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    userId: userId(),
    kind: text("kind").notNull(),
    expiresAt: instant("expires_at").notNull(),
    lastSeenAt: instant("last_seen_at").notNull(),
    userAgent: text("user_agent"),
    ip: inet("ip"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("session_kind_check", sql`${t.kind} IN ('cookie', 'bearer')`),
    check("session_id_check", sql`${t.id} ~ '^[0-9a-f]{64}$'`),
    index("session_user_id_idx").on(t.userId),
  ],
);

export const consents = pgTable(
  "consent",
  {
    id: id(),
    userId: userId(),
    kind: text("kind").notNull(),
    documentVersion: text("document_version").notNull(),
    acceptedAt: instant("accepted_at").notNull(),
    ip: inet("ip"),
    userAgent: text("user_agent"),
  },
  (t) => [check("consent_kind_check", sql`${t.kind} IN ('pd_processing', 'terms')`)],
);

export const workspaces = pgTable(
  "workspace",
  {
    id: id(),
    name: text("name").notNull(),
    plan: text("plan").notNull(),
    defaultCurrency: char("default_currency", { length: 3 }).notNull(),
    defaultTimezone: text("default_timezone").notNull(),
    lateCancelWindowHours: integer("late_cancel_window_hours").notNull().default(24),
    lateCancelChargePct: integer("late_cancel_charge_pct").notNull().default(100),
    noShowChargePct: integer("no_show_charge_pct").notNull().default(100),
    deletionScheduledAt: instant("deletion_scheduled_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check("workspace_plan_check", sql`${t.plan} IN ('beta', 'free', 'pro')`)],
);

const workspaceId = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id);

export const workspaceMembers = pgTable(
  "workspace_member",
  {
    workspaceId: workspaceId(),
    userId: userId(),
    role: text("role").notNull(),
    icalTokenHash: text("ical_token_hash"),
    icalAnonymized: boolean("ical_anonymized").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    check("workspace_member_role_check", sql`${t.role} = 'owner'`),
    uniqueIndex("workspace_member_owner_user_id_idx").on(t.userId).where(sql`${t.role} = 'owner'`),
  ],
);

export const productEvents = pgTable(
  "product_event",
  {
    id: id(),
    workspaceId: uuid("workspace_id").references(() => workspaces.id),
    userId: userId(),
    name: text("name").notNull(),
    props: jsonb("props").notNull().default({}),
    occurredAt: instant("occurred_at").notNull(),
  },
  (t) => [
    check("product_event_workspace_check", sql`${t.workspaceId} IS NOT NULL OR ${t.name} = 'login'`),
    check(
      "product_event_name_check",
      sql`${t.name} IN ('login', 'lesson_opened', 'next_lesson_opened', 'template_copied', 'messenger_opened', 'pwa_installed')`,
    ),
  ],
);
