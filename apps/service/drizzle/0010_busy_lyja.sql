CREATE TABLE "recovery_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"credential_version" integer NOT NULL,
	"actor_security_version" integer NOT NULL,
	"membership_version" integer NOT NULL,
	"tenant_authorization_version" integer NOT NULL,
	"secret_hash" text NOT NULL,
	"status" text DEFAULT 'delivery_pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"invalidated_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recovery_challenges_status_ck" CHECK ("recovery_challenges"."status" IN ('delivery_pending', 'pending', 'consumed', 'invalidated', 'expired')),
	CONSTRAINT "recovery_challenges_hash_ck" CHECK ("recovery_challenges"."secret_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "recovery_challenges_credential_version_ck" CHECK ("recovery_challenges"."credential_version" > 0),
	CONSTRAINT "recovery_challenges_actor_security_version_ck" CHECK ("recovery_challenges"."actor_security_version" > 0),
	CONSTRAINT "recovery_challenges_membership_version_ck" CHECK ("recovery_challenges"."membership_version" > 0),
	CONSTRAINT "recovery_challenges_tenant_authorization_version_ck" CHECK ("recovery_challenges"."tenant_authorization_version" > 0),
	CONSTRAINT "recovery_challenges_version_positive_ck" CHECK ("recovery_challenges"."version" > 0),
	CONSTRAINT "recovery_challenges_terminal_time_ck" CHECK (
      ("recovery_challenges"."status" = 'consumed') = ("recovery_challenges"."consumed_at" IS NOT NULL)
      AND ("recovery_challenges"."status" = 'invalidated') = ("recovery_challenges"."invalidated_at" IS NOT NULL)
    )
);
--> statement-breakpoint
ALTER TABLE "recovery_challenges" ADD CONSTRAINT "recovery_challenges_credential_fk" FOREIGN KEY ("tenant_id","actor_id") REFERENCES "public"."local_credentials"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recovery_challenges_pending_actor_uq" ON "recovery_challenges" USING btree ("tenant_id","actor_id") WHERE "recovery_challenges"."status" IN ('delivery_pending', 'pending');--> statement-breakpoint
CREATE UNIQUE INDEX "recovery_challenges_secret_hash_uq" ON "recovery_challenges" USING btree ("secret_hash");--> statement-breakpoint
CREATE INDEX "recovery_challenges_expiry_idx" ON "recovery_challenges" USING btree ("expires_at") WHERE "recovery_challenges"."status" IN ('delivery_pending', 'pending');
--> statement-breakpoint
CREATE FUNCTION "m09_bump_tenant_recovery_version"() RETURNS trigger AS $$
BEGIN
	IF OLD.status IS DISTINCT FROM NEW.status OR
		OLD.local_authentication_enabled IS DISTINCT FROM NEW.local_authentication_enabled THEN
		NEW.authorization_version := OLD.authorization_version + 1;
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER "tenants_recovery_version_trg"
	BEFORE UPDATE OF status, local_authentication_enabled ON "tenants"
	FOR EACH ROW EXECUTE FUNCTION "m09_bump_tenant_recovery_version"();