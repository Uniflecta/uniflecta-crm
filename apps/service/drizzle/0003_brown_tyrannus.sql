CREATE TABLE "actors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_id" text NOT NULL,
	"display_name" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"parent_business_unit_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_units_not_own_parent_ck" CHECK ("business_units"."parent_business_unit_id" IS NULL OR "business_units"."parent_business_unit_id" <> "business_units"."id")
);
--> statement-breakpoint
CREATE TABLE "team_memberships" (
	"tenant_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "teams" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant_memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
INSERT INTO "tenants" ("id", "name")
SELECT "tenant_id", 'Migrated tenant ' || "tenant_id"::text
FROM (
	SELECT "tenant_id" FROM "contacts"
	UNION
	SELECT "tenant_id" FROM "accounts"
) AS existing_tenants;
--> statement-breakpoint
ALTER TABLE "business_units" ADD CONSTRAINT "business_units_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_memberships" ADD CONSTRAINT "tenant_memberships_actor_id_actors_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."actors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "actors_subject_id_uq" ON "actors" USING btree ("subject_id");--> statement-breakpoint
CREATE UNIQUE INDEX "business_units_tenant_id_id_uq" ON "business_units" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "business_units_tenant_name_uq" ON "business_units" USING btree ("tenant_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "team_memberships_pk" ON "team_memberships" USING btree ("tenant_id","team_id","actor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "teams_tenant_id_id_uq" ON "teams" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "teams_tenant_name_uq" ON "teams" USING btree ("tenant_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_memberships_tenant_id_id_uq" ON "tenant_memberships" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_memberships_tenant_actor_uq" ON "tenant_memberships" USING btree ("tenant_id","actor_id");--> statement-breakpoint
CREATE INDEX "tenant_memberships_actor_idx" ON "tenant_memberships" USING btree ("actor_id","status");--> statement-breakpoint
ALTER TABLE "business_units" ADD CONSTRAINT "business_units_parent_same_tenant_fk" FOREIGN KEY ("tenant_id","parent_business_unit_id") REFERENCES "public"."business_units"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_memberships" ADD CONSTRAINT "team_memberships_team_same_tenant_fk" FOREIGN KEY ("tenant_id","team_id") REFERENCES "public"."teams"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_memberships" ADD CONSTRAINT "team_memberships_actor_same_tenant_fk" FOREIGN KEY ("tenant_id","actor_id") REFERENCES "public"."tenant_memberships"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_owner_membership_same_tenant_fk" FOREIGN KEY ("tenant_id","owner_id") REFERENCES "public"."tenant_memberships"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_secondary_owner_membership_same_tenant_fk" FOREIGN KEY ("tenant_id","secondary_owner_id") REFERENCES "public"."tenant_memberships"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_business_unit_same_tenant_fk" FOREIGN KEY ("tenant_id","business_unit_id") REFERENCES "public"."business_units"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_owner_membership_same_tenant_fk" FOREIGN KEY ("tenant_id","owner_id") REFERENCES "public"."tenant_memberships"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_secondary_owner_membership_same_tenant_fk" FOREIGN KEY ("tenant_id","secondary_owner_id") REFERENCES "public"."tenant_memberships"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_business_unit_same_tenant_fk" FOREIGN KEY ("tenant_id","business_unit_id") REFERENCES "public"."business_units"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;