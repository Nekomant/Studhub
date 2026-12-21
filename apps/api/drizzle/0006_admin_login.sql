CREATE TABLE "admin_session" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "admin_session_hash" CHECK ("admin_session"."id" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "platform_staff" ADD COLUMN "pending_hash" text;--> statement-breakpoint
ALTER TABLE "platform_staff" ADD COLUMN "pending_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "platform_staff" ADD COLUMN "last_step" bigint;--> statement-breakpoint
ALTER TABLE "platform_staff" ADD COLUMN "attempt_step" bigint;--> statement-breakpoint
ALTER TABLE "platform_staff" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "admin_session" ADD CONSTRAINT "admin_session_user_id_platform_staff_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."platform_staff"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_staff" ADD CONSTRAINT "platform_staff_pending_hash_unique" UNIQUE("pending_hash");