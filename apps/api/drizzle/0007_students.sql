CREATE TABLE "goal" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"student_id" uuid NOT NULL,
	"text" text NOT NULL,
	"done_at" timestamp with time zone,
	"position" integer NOT NULL,
	CONSTRAINT "goal_position" CHECK ("goal"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "student_price" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"student_id" uuid NOT NULL,
	"price_minor" bigint NOT NULL,
	"valid_from" date NOT NULL,
	CONSTRAINT "student_price_student_id_valid_from_unique" UNIQUE("student_id","valid_from"),
	CONSTRAINT "student_price_range" CHECK ("student_price"."price_minor" between 0 and 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE "student" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"timezone" text NOT NULL,
	"currency" char(3) NOT NULL,
	"telegram_username" text,
	"phone" text,
	"whatsapp_phone" text,
	"meeting_place" text,
	"level" text,
	"exam" text,
	"exam_deadline" date,
	"about" text,
	"late_cancel_window_hours" integer,
	"late_cancel_charge_pct" integer,
	"no_show_charge_pct" integer,
	"consent_received_on" date,
	"archived_at" timestamp with time zone,
	CONSTRAINT "student_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "student_status" CHECK ("student"."status" in ('active','archived')),
	CONSTRAINT "student_currency" CHECK ("student"."currency" in ('RUB','KZT','USD')),
	CONSTRAINT "student_level" CHECK ("student"."level" in ('A1','A2','B1','B2','C1','C2')),
	CONSTRAINT "student_policy" CHECK (num_nonnulls("student"."late_cancel_window_hours","student"."late_cancel_charge_pct","student"."no_show_charge_pct") in (0,3) and "student"."late_cancel_window_hours" between 0 and 168 and "student"."late_cancel_charge_pct" between 0 and 100 and "student"."no_show_charge_pct" between 0 and 100)
);
--> statement-breakpoint
ALTER TABLE "goal" ADD CONSTRAINT "goal_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goal" ADD CONSTRAINT "goal_workspace_id_student_id_student_workspace_id_id_fk" FOREIGN KEY ("workspace_id","student_id") REFERENCES "public"."student"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_price" ADD CONSTRAINT "student_price_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_price" ADD CONSTRAINT "student_price_workspace_id_student_id_student_workspace_id_id_fk" FOREIGN KEY ("workspace_id","student_id") REFERENCES "public"."student"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student" ADD CONSTRAINT "student_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "goal_order" ON "goal" USING btree ("student_id","position");