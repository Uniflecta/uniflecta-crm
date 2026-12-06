CREATE TABLE "account_addresses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"label" text,
	"is_primary" boolean DEFAULT false NOT NULL,
	"line1" text NOT NULL,
	"line2" text,
	"locality" text,
	"region" text,
	"postal_code" text,
	"country_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_classifications" (
	"tenant_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"classification" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_tags" (
	"tenant_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"tag" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"legal_name" text NOT NULL,
	"trading_name" text,
	"registration_identifier" text,
	"tax_identifier" text,
	"industry" text,
	"size" text,
	"website" text,
	"region" text,
	"status" text DEFAULT 'prospect' NOT NULL,
	"owner_id" uuid,
	"secondary_owner_id" uuid,
	"business_unit_id" uuid,
	"territory_id" uuid,
	"parent_account_id" uuid,
	"health" text,
	"strategic_importance" text,
	"customer_tier" text,
	"renewal_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "accounts_not_own_parent_ck" CHECK ("accounts"."parent_account_id" IS NULL OR "accounts"."parent_account_id" <> "accounts"."id"),
	CONSTRAINT "accounts_version_positive_ck" CHECK ("accounts"."version" > 0),
	CONSTRAINT "accounts_legal_name_nonempty_ck" CHECK (length(trim("accounts"."legal_name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "contact_account_affiliations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"role" text,
	"relationship_type" text DEFAULT 'employee' NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"valid_from" date NOT NULL,
	"valid_to" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "contact_account_affiliations_valid_period_ck" CHECK ("contact_account_affiliations"."valid_to" IS NULL OR "contact_account_affiliations"."valid_to" >= "contact_account_affiliations"."valid_from")
);
--> statement-breakpoint
CREATE TABLE "contact_addresses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"label" text,
	"is_primary" boolean DEFAULT false NOT NULL,
	"line1" text NOT NULL,
	"line2" text,
	"locality" text,
	"region" text,
	"postal_code" text,
	"country_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contact_classifications" (
	"tenant_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"classification" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contact_consent_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"purpose" text NOT NULL,
	"decision" text NOT NULL,
	"lawful_basis" text,
	"evidence" text,
	"source" text,
	"actor_id" uuid,
	"effective_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"metadata" jsonb,
	CONSTRAINT "contact_consent_events_decision_ck" CHECK ("contact_consent_events"."decision" IN ('granted', 'denied', 'withdrawn', 'not_applicable'))
);
--> statement-breakpoint
CREATE TABLE "contact_emails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"email" text NOT NULL,
	"normalized_email" text NOT NULL,
	"label" text,
	"is_primary" boolean DEFAULT false NOT NULL,
	"is_verified" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "contact_emails_nonempty_ck" CHECK (length(trim("contact_emails"."email")) > 0 AND length(trim("contact_emails"."normalized_email")) > 0)
);
--> statement-breakpoint
CREATE TABLE "contact_phones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"phone_number" text NOT NULL,
	"normalized_phone_number" text NOT NULL,
	"label" text,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contact_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"profile_type" text NOT NULL,
	"url" text NOT NULL,
	"label" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contact_tags" (
	"tenant_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"tag" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"given_name" text,
	"middle_name" text,
	"family_name" text,
	"preferred_name" text,
	"professional_title" text,
	"job_role" text,
	"department" text,
	"status" text DEFAULT 'active' NOT NULL,
	"source" text,
	"acquired_at" timestamp with time zone,
	"preferred_channel" text,
	"language" text,
	"time_zone" text,
	"owner_id" uuid,
	"secondary_owner_id" uuid,
	"business_unit_id" uuid,
	"do_not_contact" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "contacts_version_positive_ck" CHECK ("contacts"."version" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "account_addresses_tenant_id_id_uq" ON "account_addresses" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "account_addresses_account_idx" ON "account_addresses" USING btree ("tenant_id","account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "account_addresses_primary_uq" ON "account_addresses" USING btree ("tenant_id","account_id") WHERE "account_addresses"."is_primary";--> statement-breakpoint
CREATE UNIQUE INDEX "account_classifications_pk" ON "account_classifications" USING btree ("tenant_id","account_id","classification");--> statement-breakpoint
CREATE UNIQUE INDEX "account_tags_pk" ON "account_tags" USING btree ("tenant_id","account_id","tag");--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_tenant_id_id_uq" ON "accounts" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "accounts_tenant_status_idx" ON "accounts" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "accounts_tenant_owner_idx" ON "accounts" USING btree ("tenant_id","owner_id");--> statement-breakpoint
CREATE INDEX "accounts_tenant_parent_idx" ON "accounts" USING btree ("tenant_id","parent_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_account_affiliations_tenant_id_id_uq" ON "contact_account_affiliations" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "contact_account_affiliations_contact_idx" ON "contact_account_affiliations" USING btree ("tenant_id","contact_id","valid_from");--> statement-breakpoint
CREATE INDEX "contact_account_affiliations_account_idx" ON "contact_account_affiliations" USING btree ("tenant_id","account_id","valid_from");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_account_affiliations_current_primary_uq" ON "contact_account_affiliations" USING btree ("tenant_id","contact_id") WHERE "contact_account_affiliations"."is_primary" AND "contact_account_affiliations"."valid_to" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_addresses_tenant_id_id_uq" ON "contact_addresses" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "contact_addresses_contact_idx" ON "contact_addresses" USING btree ("tenant_id","contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_addresses_primary_uq" ON "contact_addresses" USING btree ("tenant_id","contact_id") WHERE "contact_addresses"."is_primary";--> statement-breakpoint
CREATE UNIQUE INDEX "contact_classifications_pk" ON "contact_classifications" USING btree ("tenant_id","contact_id","classification");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_consent_events_tenant_id_id_uq" ON "contact_consent_events" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "contact_consent_events_contact_time_idx" ON "contact_consent_events" USING btree ("tenant_id","contact_id","effective_at");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_emails_tenant_id_id_uq" ON "contact_emails" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_emails_per_contact_uq" ON "contact_emails" USING btree ("tenant_id","contact_id","normalized_email");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_emails_primary_uq" ON "contact_emails" USING btree ("tenant_id","contact_id") WHERE "contact_emails"."is_primary";--> statement-breakpoint
CREATE INDEX "contact_emails_lookup_idx" ON "contact_emails" USING btree ("tenant_id","normalized_email");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_phones_tenant_id_id_uq" ON "contact_phones" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_phones_per_contact_uq" ON "contact_phones" USING btree ("tenant_id","contact_id","normalized_phone_number");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_phones_primary_uq" ON "contact_phones" USING btree ("tenant_id","contact_id") WHERE "contact_phones"."is_primary";--> statement-breakpoint
CREATE INDEX "contact_phones_lookup_idx" ON "contact_phones" USING btree ("tenant_id","normalized_phone_number");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_profiles_tenant_id_id_uq" ON "contact_profiles" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "contact_profiles_contact_idx" ON "contact_profiles" USING btree ("tenant_id","contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_tags_pk" ON "contact_tags" USING btree ("tenant_id","contact_id","tag");--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_tenant_id_id_uq" ON "contacts" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE INDEX "contacts_tenant_status_idx" ON "contacts" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "contacts_tenant_owner_idx" ON "contacts" USING btree ("tenant_id","owner_id");--> statement-breakpoint
CREATE INDEX "contacts_tenant_name_idx" ON "contacts" USING btree ("tenant_id","family_name","given_name");
--> statement-breakpoint
ALTER TABLE "account_addresses" ADD CONSTRAINT "account_addresses_account_same_tenant_fk" FOREIGN KEY ("tenant_id","account_id") REFERENCES "public"."accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_classifications" ADD CONSTRAINT "account_classifications_account_same_tenant_fk" FOREIGN KEY ("tenant_id","account_id") REFERENCES "public"."accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_tags" ADD CONSTRAINT "account_tags_account_same_tenant_fk" FOREIGN KEY ("tenant_id","account_id") REFERENCES "public"."accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_parent_same_tenant_fk" FOREIGN KEY ("tenant_id","parent_account_id") REFERENCES "public"."accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_account_affiliations" ADD CONSTRAINT "contact_account_affiliations_contact_same_tenant_fk" FOREIGN KEY ("tenant_id","contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_account_affiliations" ADD CONSTRAINT "contact_account_affiliations_account_same_tenant_fk" FOREIGN KEY ("tenant_id","account_id") REFERENCES "public"."accounts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_addresses" ADD CONSTRAINT "contact_addresses_contact_same_tenant_fk" FOREIGN KEY ("tenant_id","contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_classifications" ADD CONSTRAINT "contact_classifications_contact_same_tenant_fk" FOREIGN KEY ("tenant_id","contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_consent_events" ADD CONSTRAINT "contact_consent_events_contact_same_tenant_fk" FOREIGN KEY ("tenant_id","contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_emails" ADD CONSTRAINT "contact_emails_contact_same_tenant_fk" FOREIGN KEY ("tenant_id","contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_phones" ADD CONSTRAINT "contact_phones_contact_same_tenant_fk" FOREIGN KEY ("tenant_id","contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_profiles" ADD CONSTRAINT "contact_profiles_contact_same_tenant_fk" FOREIGN KEY ("tenant_id","contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_tags" ADD CONSTRAINT "contact_tags_contact_same_tenant_fk" FOREIGN KEY ("tenant_id","contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;