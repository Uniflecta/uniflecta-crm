CREATE TABLE "local_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"username" text NOT NULL,
	"normalized_username" text NOT NULL,
	"password_hash" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"password_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "local_credentials_status_ck" CHECK ("local_credentials"."status" IN ('active', 'disabled', 'revoked')),
	CONSTRAINT "local_credentials_version_positive_ck" CHECK ("local_credentials"."version" > 0),
	CONSTRAINT "local_credentials_username_nonempty_ck" CHECK (length(trim("local_credentials"."username")) > 0 AND length(trim("local_credentials"."normalized_username")) > 0),
	CONSTRAINT "local_credentials_hash_nonempty_ck" CHECK (length("local_credentials"."password_hash") > 0)
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "local_authentication_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "local_credentials" ADD CONSTRAINT "local_credentials_membership_fk" FOREIGN KEY ("tenant_id","actor_id") REFERENCES "public"."tenant_memberships"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "local_credentials_tenant_actor_uq" ON "local_credentials" USING btree ("tenant_id","actor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "local_credentials_tenant_username_uq" ON "local_credentials" USING btree ("tenant_id","normalized_username");