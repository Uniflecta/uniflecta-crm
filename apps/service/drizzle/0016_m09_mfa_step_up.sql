ALTER TABLE "tenants" ADD COLUMN "local_mfa_required" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE "mfa_factors" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "actor_id" uuid NOT NULL,
  "encrypted_secret" text NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "enrollment_expires_at" timestamp with time zone NOT NULL,
  "verified_at" timestamp with time zone,
  "last_accepted_counter" integer,
  "version" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "mfa_factors_membership_fk" FOREIGN KEY ("tenant_id", "actor_id") REFERENCES "tenant_memberships"("tenant_id", "actor_id"),
  CONSTRAINT "mfa_factors_status_ck" CHECK ("status" IN ('pending', 'active', 'disabled')),
  CONSTRAINT "mfa_factors_encrypted_secret_ck" CHECK (length("encrypted_secret") BETWEEN 32 AND 1024),
  CONSTRAINT "mfa_factors_version_positive_ck" CHECK ("version" > 0),
  CONSTRAINT "mfa_factors_verified_consistency_ck" CHECK (("status" = 'active') = ("verified_at" IS NOT NULL)),
  CONSTRAINT "mfa_factors_counter_nonnegative_ck" CHECK ("last_accepted_counter" IS NULL OR "last_accepted_counter" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "mfa_factors_tenant_actor_uq" ON "mfa_factors" USING btree ("tenant_id", "actor_id");
--> statement-breakpoint
CREATE TABLE "mfa_recovery_codes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "actor_id" uuid NOT NULL,
  "code_hash" text NOT NULL,
  "consumed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "mfa_recovery_codes_factor_fk" FOREIGN KEY ("tenant_id", "actor_id") REFERENCES "mfa_factors"("tenant_id", "actor_id"),
  CONSTRAINT "mfa_recovery_codes_hash_ck" CHECK ("code_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "mfa_recovery_codes_hash_uq" ON "mfa_recovery_codes" USING btree ("code_hash");
--> statement-breakpoint
CREATE INDEX "mfa_recovery_codes_actor_idx" ON "mfa_recovery_codes" USING btree ("tenant_id", "actor_id", "consumed_at");
--> statement-breakpoint
CREATE TABLE "step_up_grants" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "session_id_hash" text NOT NULL,
  "tenant_id" uuid NOT NULL,
  "actor_id" uuid NOT NULL,
  "membership_id" uuid NOT NULL,
  "action" text NOT NULL,
  "assurance" text NOT NULL,
  "authenticated_at" timestamp with time zone NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "step_up_grants_membership_fk" FOREIGN KEY ("tenant_id", "membership_id", "actor_id") REFERENCES "tenant_memberships"("tenant_id", "id", "actor_id"),
  CONSTRAINT "step_up_grants_session_hash_ck" CHECK ("session_id_hash" ~ '^[A-Za-z0-9_-]{43}$'),
  CONSTRAINT "step_up_grants_action_ck" CHECK ("action" ~ '^[a-z][a-z0-9._:-]{0,127}$'),
  CONSTRAINT "step_up_grants_assurance_ck" CHECK (length("assurance") BETWEEN 1 AND 128),
  CONSTRAINT "step_up_grants_expiry_ck" CHECK ("expires_at" > "authenticated_at")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "step_up_grants_scope_uq" ON "step_up_grants" USING btree ("session_id_hash", "action");
--> statement-breakpoint
CREATE INDEX "step_up_grants_expiry_idx" ON "step_up_grants" USING btree ("expires_at");