CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"company_name" text,
	"status_key" text DEFAULT 'new' NOT NULL,
	"status_definition_version" integer,
	"owner_id" uuid,
	"linked_contact_id" uuid,
	"linked_account_id" uuid,
	"qualification_configuration_ref" text,
	"expected_value" numeric(18, 4),
	"currency_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "leads_name_nonempty_ck" CHECK (length(trim("leads"."name")) > 0),
	CONSTRAINT "leads_status_key_nonempty_ck" CHECK (length(trim("leads"."status_key")) > 0),
	CONSTRAINT "leads_status_definition_version_ck" CHECK ("leads"."status_definition_version" IS NULL OR "leads"."status_definition_version" > 0),
	CONSTRAINT "leads_qualification_configuration_ref_ck" CHECK ("leads"."qualification_configuration_ref" IS NULL OR length(trim("leads"."qualification_configuration_ref")) > 0),
	CONSTRAINT "leads_expected_value_nonnegative_ck" CHECK ("leads"."expected_value" IS NULL OR "leads"."expected_value" >= 0),
	CONSTRAINT "leads_currency_code_ck" CHECK ("leads"."currency_code" IS NULL OR "leads"."currency_code" ~ '^[A-Z]{3}$'),
	CONSTRAINT "leads_version_positive_ck" CHECK ("leads"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "opportunities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status_key" text DEFAULT 'open' NOT NULL,
	"status_definition_version" integer,
	"opportunity_type_key" text,
	"owner_id" uuid,
	"account_id" uuid,
	"primary_contact_id" uuid,
	"pipeline_id" uuid,
	"stage_id" uuid,
	"expected_value" numeric(18, 4),
	"currency_code" text,
	"probability" numeric(5, 2),
	"expected_close_date" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "opportunities_name_nonempty_ck" CHECK (length(trim("opportunities"."name")) > 0),
	CONSTRAINT "opportunities_status_key_nonempty_ck" CHECK (length(trim("opportunities"."status_key")) > 0),
	CONSTRAINT "opportunities_type_key_nonempty_ck" CHECK ("opportunities"."opportunity_type_key" IS NULL OR length(trim("opportunities"."opportunity_type_key")) > 0),
	CONSTRAINT "opportunities_status_definition_version_ck" CHECK ("opportunities"."status_definition_version" IS NULL OR "opportunities"."status_definition_version" > 0),
	CONSTRAINT "opportunities_pipeline_stage_pair_ck" CHECK (("opportunities"."pipeline_id" IS NULL) = ("opportunities"."stage_id" IS NULL)),
	CONSTRAINT "opportunities_expected_value_nonnegative_ck" CHECK ("opportunities"."expected_value" IS NULL OR "opportunities"."expected_value" >= 0),
	CONSTRAINT "opportunities_currency_code_ck" CHECK ("opportunities"."currency_code" IS NULL OR "opportunities"."currency_code" ~ '^[A-Z]{3}$'),
	CONSTRAINT "opportunities_probability_range_ck" CHECK ("opportunities"."probability" IS NULL OR ("opportunities"."probability" >= 0 AND "opportunities"."probability" <= 100)),
	CONSTRAINT "opportunities_version_positive_ck" CHECK ("opportunities"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "opportunity_contacts" (
	"tenant_id" uuid NOT NULL,
	"opportunity_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"role_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opportunity_contacts_role_nonempty_ck" CHECK (length(trim("opportunity_contacts"."role_key")) > 0)
);
--> statement-breakpoint
CREATE TABLE "sales_pipeline_stages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"pipeline_id" uuid NOT NULL,
	"stage_key" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"position" integer NOT NULL,
	"default_probability" numeric(5, 2),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "sales_pipeline_stages_key_nonempty_ck" CHECK (length(trim("sales_pipeline_stages"."stage_key")) > 0),
	CONSTRAINT "sales_pipeline_stages_name_nonempty_ck" CHECK (length(trim("sales_pipeline_stages"."name")) > 0),
	CONSTRAINT "sales_pipeline_stages_position_nonnegative_ck" CHECK ("sales_pipeline_stages"."position" >= 0),
	CONSTRAINT "sales_pipeline_stages_probability_range_ck" CHECK ("sales_pipeline_stages"."default_probability" IS NULL OR ("sales_pipeline_stages"."default_probability" >= 0 AND "sales_pipeline_stages"."default_probability" <= 100)),
	CONSTRAINT "sales_pipeline_stages_version_positive_ck" CHECK ("sales_pipeline_stages"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "sales_pipelines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"pipeline_key" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"configuration_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "sales_pipelines_key_nonempty_ck" CHECK (length(trim("sales_pipelines"."pipeline_key")) > 0),
	CONSTRAINT "sales_pipelines_name_nonempty_ck" CHECK (length(trim("sales_pipelines"."name")) > 0),
	CONSTRAINT "sales_pipelines_configuration_ref_ck" CHECK ("sales_pipelines"."configuration_ref" IS NULL OR length(trim("sales_pipelines"."configuration_ref")) > 0),
	CONSTRAINT "sales_pipelines_version_positive_ck" CHECK ("sales_pipelines"."version" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "leads_tenant_id_id_uq" ON "leads" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "leads_tenant_status_idx" ON "leads" USING btree ("tenant_id","status_key");--> statement-breakpoint
CREATE INDEX "leads_tenant_owner_idx" ON "leads" USING btree ("tenant_id","owner_id");--> statement-breakpoint
CREATE INDEX "leads_tenant_created_idx" ON "leads" USING btree ("tenant_id","created_at","id");--> statement-breakpoint
CREATE INDEX "leads_tenant_contact_idx" ON "leads" USING btree ("tenant_id","linked_contact_id");--> statement-breakpoint
CREATE INDEX "leads_tenant_account_idx" ON "leads" USING btree ("tenant_id","linked_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "opportunities_tenant_id_id_uq" ON "opportunities" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "opportunities_tenant_status_idx" ON "opportunities" USING btree ("tenant_id","status_key");--> statement-breakpoint
CREATE INDEX "opportunities_tenant_owner_idx" ON "opportunities" USING btree ("tenant_id","owner_id");--> statement-breakpoint
CREATE INDEX "opportunities_tenant_account_idx" ON "opportunities" USING btree ("tenant_id","account_id");--> statement-breakpoint
CREATE INDEX "opportunities_tenant_contact_idx" ON "opportunities" USING btree ("tenant_id","primary_contact_id");--> statement-breakpoint
CREATE INDEX "opportunities_tenant_pipeline_stage_idx" ON "opportunities" USING btree ("tenant_id","pipeline_id","stage_id");--> statement-breakpoint
CREATE INDEX "opportunities_tenant_close_date_idx" ON "opportunities" USING btree ("tenant_id","expected_close_date");--> statement-breakpoint
CREATE UNIQUE INDEX "opportunity_contacts_tenant_opportunity_contact_role_uq" ON "opportunity_contacts" USING btree ("tenant_id","opportunity_id","contact_id","role_key");--> statement-breakpoint
CREATE INDEX "opportunity_contacts_tenant_contact_idx" ON "opportunity_contacts" USING btree ("tenant_id","contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_pipeline_stages_tenant_id_id_uq" ON "sales_pipeline_stages" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_pipeline_stages_tenant_pipeline_id_id_uq" ON "sales_pipeline_stages" USING btree ("tenant_id","pipeline_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_pipeline_stages_tenant_pipeline_key_uq" ON "sales_pipeline_stages" USING btree ("tenant_id","pipeline_id","stage_key");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_pipeline_stages_tenant_pipeline_position_uq" ON "sales_pipeline_stages" USING btree ("tenant_id","pipeline_id","position");--> statement-breakpoint
CREATE INDEX "sales_pipeline_stages_tenant_pipeline_order_idx" ON "sales_pipeline_stages" USING btree ("tenant_id","pipeline_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_pipelines_tenant_id_id_uq" ON "sales_pipelines" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_pipelines_tenant_key_uq" ON "sales_pipelines" USING btree ("tenant_id","pipeline_key");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_pipelines_tenant_name_uq" ON "sales_pipelines" USING btree ("tenant_id","name");
--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_owner_membership_same_tenant_fk" FOREIGN KEY ("tenant_id","owner_id") REFERENCES "public"."tenant_memberships"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_contact_same_tenant_fk" FOREIGN KEY ("tenant_id","linked_contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_account_same_tenant_fk" FOREIGN KEY ("tenant_id","linked_account_id") REFERENCES "public"."accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_owner_membership_same_tenant_fk" FOREIGN KEY ("tenant_id","owner_id") REFERENCES "public"."tenant_memberships"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_account_same_tenant_fk" FOREIGN KEY ("tenant_id","account_id") REFERENCES "public"."accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_contact_same_tenant_fk" FOREIGN KEY ("tenant_id","primary_contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_stage_same_tenant_pipeline_fk" FOREIGN KEY ("tenant_id","pipeline_id","stage_id") REFERENCES "public"."sales_pipeline_stages"("tenant_id","pipeline_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_contacts" ADD CONSTRAINT "opportunity_contacts_opportunity_same_tenant_fk" FOREIGN KEY ("tenant_id","opportunity_id") REFERENCES "public"."opportunities"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunity_contacts" ADD CONSTRAINT "opportunity_contacts_contact_same_tenant_fk" FOREIGN KEY ("tenant_id","contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_pipeline_stages" ADD CONSTRAINT "sales_pipeline_stages_pipeline_same_tenant_fk" FOREIGN KEY ("tenant_id","pipeline_id") REFERENCES "public"."sales_pipelines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_pipelines" ADD CONSTRAINT "sales_pipelines_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;