CREATE TABLE "account_external_identifiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"source_system" text NOT NULL,
	"external_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_relationships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"source_account_id" uuid NOT NULL,
	"target_account_id" uuid NOT NULL,
	"relationship_type" text NOT NULL,
	"strength" integer,
	"sentiment" text,
	"engagement_indicator" text,
	"valid_from" date NOT NULL,
	"valid_to" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "account_relationships_distinct_accounts_ck" CHECK ("account_relationships"."source_account_id" <> "account_relationships"."target_account_id"),
	CONSTRAINT "account_relationships_valid_period_ck" CHECK ("account_relationships"."valid_to" IS NULL OR "account_relationships"."valid_to" >= "account_relationships"."valid_from"),
	CONSTRAINT "account_relationships_strength_range_ck" CHECK ("account_relationships"."strength" IS NULL OR ("account_relationships"."strength" >= 0 AND "account_relationships"."strength" <= 100))
);
--> statement-breakpoint
CREATE TABLE "contact_external_identifiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"source_system" text NOT NULL,
	"external_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contact_relationships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"source_contact_id" uuid NOT NULL,
	"target_contact_id" uuid NOT NULL,
	"relationship_type" text NOT NULL,
	"strength" integer,
	"sentiment" text,
	"engagement_indicator" text,
	"valid_from" date NOT NULL,
	"valid_to" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "contact_relationships_distinct_contacts_ck" CHECK ("contact_relationships"."source_contact_id" <> "contact_relationships"."target_contact_id"),
	CONSTRAINT "contact_relationships_valid_period_ck" CHECK ("contact_relationships"."valid_to" IS NULL OR "contact_relationships"."valid_to" >= "contact_relationships"."valid_from"),
	CONSTRAINT "contact_relationships_strength_range_ck" CHECK ("contact_relationships"."strength" IS NULL OR ("contact_relationships"."strength" >= 0 AND "contact_relationships"."strength" <= 100))
);
--> statement-breakpoint
ALTER TABLE "account_external_identifiers" ADD CONSTRAINT "account_external_identifiers_account_same_tenant_fk" FOREIGN KEY ("tenant_id","account_id") REFERENCES "public"."accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_relationships" ADD CONSTRAINT "account_relationships_source_same_tenant_fk" FOREIGN KEY ("tenant_id","source_account_id") REFERENCES "public"."accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_relationships" ADD CONSTRAINT "account_relationships_target_same_tenant_fk" FOREIGN KEY ("tenant_id","target_account_id") REFERENCES "public"."accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_external_identifiers" ADD CONSTRAINT "contact_external_identifiers_contact_same_tenant_fk" FOREIGN KEY ("tenant_id","contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_relationships" ADD CONSTRAINT "contact_relationships_source_same_tenant_fk" FOREIGN KEY ("tenant_id","source_contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_relationships" ADD CONSTRAINT "contact_relationships_target_same_tenant_fk" FOREIGN KEY ("tenant_id","target_contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_external_identifiers_source_id_uq" ON "account_external_identifiers" USING btree ("tenant_id","source_system","external_id");--> statement-breakpoint
CREATE INDEX "account_external_identifiers_account_idx" ON "account_external_identifiers" USING btree ("tenant_id","account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "account_relationships_tenant_id_id_uq" ON "account_relationships" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "account_relationships_source_idx" ON "account_relationships" USING btree ("tenant_id","source_account_id","valid_from");--> statement-breakpoint
CREATE INDEX "account_relationships_target_idx" ON "account_relationships" USING btree ("tenant_id","target_account_id","valid_from");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_external_identifiers_source_id_uq" ON "contact_external_identifiers" USING btree ("tenant_id","source_system","external_id");--> statement-breakpoint
CREATE INDEX "contact_external_identifiers_contact_idx" ON "contact_external_identifiers" USING btree ("tenant_id","contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_relationships_tenant_id_id_uq" ON "contact_relationships" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "contact_relationships_source_idx" ON "contact_relationships" USING btree ("tenant_id","source_contact_id","valid_from");--> statement-breakpoint
CREATE INDEX "contact_relationships_target_idx" ON "contact_relationships" USING btree ("tenant_id","target_contact_id","valid_from");