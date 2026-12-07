CREATE TABLE "browser_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "session_id_hash" text NOT NULL,
  "actor_id" uuid NOT NULL REFERENCES "actors"("id"),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "membership_id" uuid NOT NULL,
  "issuer" text NOT NULL,
  "subject" text NOT NULL,
  "actor_security_version" integer NOT NULL,
  "encrypted_access_token" text NOT NULL,
  "token_expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "idle_expires_at" timestamp with time zone NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "browser_sessions_hash_uq" ON "browser_sessions" USING btree ("session_id_hash");
--> statement-breakpoint
CREATE INDEX "browser_sessions_actor_idx" ON "browser_sessions" USING btree ("actor_id", "expires_at");
--> statement-breakpoint
ALTER TABLE "browser_sessions" ADD CONSTRAINT "browser_sessions_membership_fk" FOREIGN KEY ("tenant_id", "membership_id", "actor_id") REFERENCES "tenant_memberships"("tenant_id", "id", "actor_id");
--> statement-breakpoint
ALTER TABLE "browser_sessions" ADD CONSTRAINT "browser_sessions_hash_ck" CHECK ("session_id_hash" ~ '^[A-Za-z0-9_-]{43}$');
--> statement-breakpoint
ALTER TABLE "browser_sessions" ADD CONSTRAINT "browser_sessions_subject_ck" CHECK (length(trim("subject")) BETWEEN 1 AND 256);
--> statement-breakpoint
ALTER TABLE "browser_sessions" ADD CONSTRAINT "browser_sessions_version_ck" CHECK ("actor_security_version" > 0);
--> statement-breakpoint
ALTER TABLE "browser_sessions" ADD CONSTRAINT "browser_sessions_period_ck" CHECK ("idle_expires_at" <= "expires_at" AND "expires_at" > "created_at");
--> statement-breakpoint
CREATE TABLE "browser_login_transactions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "cookie_id_hash" text NOT NULL,
  "state" text NOT NULL,
  "nonce" text NOT NULL,
  "code_verifier" text NOT NULL,
  "tenant_id" uuid NOT NULL,
  "return_to" text DEFAULT '/' NOT NULL,
  "expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "browser_login_transactions_cookie_hash_uq" ON "browser_login_transactions" USING btree ("cookie_id_hash");
--> statement-breakpoint
CREATE INDEX "browser_login_transactions_expiry_idx" ON "browser_login_transactions" USING btree ("expires_at");
--> statement-breakpoint
ALTER TABLE "browser_login_transactions" ADD CONSTRAINT "browser_login_transactions_state_ck" CHECK (length("state") BETWEEN 32 AND 256);
--> statement-breakpoint
ALTER TABLE "browser_login_transactions" ADD CONSTRAINT "browser_login_transactions_nonce_ck" CHECK (length("nonce") BETWEEN 32 AND 256);
--> statement-breakpoint
ALTER TABLE "browser_login_transactions" ADD CONSTRAINT "browser_login_transactions_verifier_ck" CHECK (length("code_verifier") BETWEEN 43 AND 128);
