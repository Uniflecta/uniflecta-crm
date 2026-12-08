ALTER TABLE "membership_role_assignments" ADD COLUMN "scope_type" text DEFAULT 'tenant' NOT NULL;
--> statement-breakpoint
ALTER TABLE "membership_role_assignments" ADD COLUMN "scope_id" text;
--> statement-breakpoint
DROP INDEX "membership_role_assignments_active_uq";
--> statement-breakpoint
CREATE UNIQUE INDEX "membership_role_assignments_active_uq" ON "membership_role_assignments" USING btree ("tenant_id", "membership_id", "role_id", "scope_type", coalesce("scope_id", '')) WHERE "status" = 'active';
--> statement-breakpoint
ALTER TABLE "membership_role_assignments" ADD CONSTRAINT "membership_role_assignments_scope_ck" CHECK ("scope_type" IN ('tenant', 'team', 'business_unit', 'department', 'territory') AND (("scope_type" = 'tenant' AND "scope_id" IS NULL) OR ("scope_type" <> 'tenant' AND "scope_id" IS NOT NULL AND length(trim("scope_id")) > 0)));
--> statement-breakpoint
CREATE TABLE "role_administration_delegations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"delegator_actor_id" uuid NOT NULL,
	"delegate_membership_id" uuid NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" text,
	"capabilities" text[] NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"effective_until" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_administration_delegations_scope_ck" CHECK ("scope_type" IN ('tenant', 'team', 'business_unit', 'department', 'territory') AND (("scope_type" = 'tenant' AND "scope_id" IS NULL) OR ("scope_type" <> 'tenant' AND "scope_id" IS NOT NULL AND length(trim("scope_id")) > 0))),
	CONSTRAINT "role_administration_delegations_capabilities_ck" CHECK (cardinality("capabilities") > 0 AND "capabilities" <@ ARRAY['role.assign', 'role.revoke', 'delegation.create', 'delegation.revoke']::text[]),
	CONSTRAINT "role_administration_delegations_status_ck" CHECK ("status" IN ('active', 'revoked', 'expired')),
	CONSTRAINT "role_administration_delegations_period_ck" CHECK ("effective_until" > "effective_from" AND "effective_until" - "effective_from" <= interval '90 days'),
	CONSTRAINT "role_administration_delegations_revoked_ck" CHECK (("status" = 'revoked') = ("revoked_at" IS NOT NULL)),
	CONSTRAINT "role_administration_delegations_version_ck" CHECK ("version" > 0)
);
--> statement-breakpoint
ALTER TABLE "role_administration_delegations" ADD CONSTRAINT "role_administration_delegations_delegate_fk" FOREIGN KEY ("tenant_id", "delegate_membership_id") REFERENCES "tenant_memberships"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "role_administration_delegations" ADD CONSTRAINT "role_administration_delegations_delegator_fk" FOREIGN KEY ("tenant_id", "delegator_actor_id") REFERENCES "tenant_memberships"("tenant_id", "actor_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "role_administration_delegations_tenant_id_id_uq" ON "role_administration_delegations" USING btree ("tenant_id", "id");
--> statement-breakpoint
CREATE INDEX "role_administration_delegations_delegate_idx" ON "role_administration_delegations" USING btree ("tenant_id", "delegate_membership_id", "status", "effective_until");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION validate_membership_role_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE membership_from timestamptz; membership_until timestamptz; membership_status text; membership_actor uuid; actor_status text; role_status text;
BEGIN
	IF NEW.status <> 'active' THEN RETURN NEW; END IF;
	PERFORM pg_advisory_xact_lock(hashtext('membership_role_assignments'), hashtext(NEW.tenant_id::text));
	SELECT m.effective_from, m.effective_until, m.status, m.actor_id, a.status INTO membership_from, membership_until, membership_status, membership_actor, actor_status
	FROM tenant_memberships m JOIN actors a ON a.id = m.actor_id WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.membership_id FOR SHARE OF m, a;
	SELECT status INTO role_status FROM authorization_roles WHERE tenant_id = NEW.tenant_id AND id = NEW.role_id FOR SHARE;
	IF membership_status IS DISTINCT FROM 'active' OR actor_status IS DISTINCT FROM 'active' OR role_status IS DISTINCT FROM 'active' THEN
		RAISE EXCEPTION 'role assignment requires active membership, actor, and role' USING ERRCODE = '23514';
	END IF;
	IF (SELECT membership_type FROM tenant_memberships WHERE tenant_id = NEW.tenant_id AND id = NEW.membership_id) = 'guest' AND NEW.scope_type = 'tenant' THEN
		RAISE EXCEPTION 'guest membership cannot receive tenant-wide role' USING ERRCODE = '23514';
	END IF;
	IF NEW.effective_from < now() - interval '2 seconds' OR NEW.effective_from < membership_from OR (membership_until IS NOT NULL AND (NEW.effective_until IS NULL OR NEW.effective_until > membership_until)) THEN
		RAISE EXCEPTION 'role assignment exceeds membership effective interval' USING ERRCODE = '23514';
	END IF;
	IF NEW.scope_type <> 'tenant' AND NOT EXISTS (
		SELECT 1 FROM membership_organization_assignments a WHERE a.tenant_id = NEW.tenant_id AND a.membership_id = NEW.membership_id AND a.organization_kind = NEW.scope_type AND a.organization_id::text = NEW.scope_id AND a.status = 'active' AND a.effective_from <= NEW.effective_from AND (a.effective_until IS NULL OR (NEW.effective_until IS NOT NULL AND NEW.effective_until <= a.effective_until))
	) THEN RAISE EXCEPTION 'role assignment scope is outside target membership' USING ERRCODE = '23514'; END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER membership_role_assignment_guard_trg BEFORE INSERT OR UPDATE ON membership_role_assignments FOR EACH ROW EXECUTE FUNCTION validate_membership_role_assignment();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION validate_role_administration_delegation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE delegate_from timestamptz; delegate_until timestamptz; delegate_expiry timestamptz; delegate_status text; delegate_kind text; delegate_actor_status text; delegator_status text; delegator_actor_status text;
BEGIN
	IF NEW.status <> 'active' THEN RETURN NEW; END IF;
	PERFORM pg_advisory_xact_lock(hashtext('role_administration_delegations'), hashtext(NEW.tenant_id::text));
	SELECT m.effective_from, m.effective_until, m.guest_expires_at, m.status, m.membership_type, a.status INTO delegate_from, delegate_until, delegate_expiry, delegate_status, delegate_kind, delegate_actor_status
	FROM tenant_memberships m JOIN actors a ON a.id = m.actor_id WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.delegate_membership_id FOR SHARE OF m, a;
	SELECT m.status, a.status INTO delegator_status, delegator_actor_status FROM tenant_memberships m JOIN actors a ON a.id = m.actor_id WHERE m.tenant_id = NEW.tenant_id AND m.actor_id = NEW.delegator_actor_id AND m.status = 'active' AND a.status = 'active' FOR SHARE OF m, a;
	IF delegate_status IS DISTINCT FROM 'active' OR delegate_actor_status IS DISTINCT FROM 'active' OR delegator_status IS DISTINCT FROM 'active' OR delegator_actor_status IS DISTINCT FROM 'active' THEN
		RAISE EXCEPTION 'delegation requires active identities and memberships' USING ERRCODE = '23514';
	END IF;
	IF delegate_kind = 'guest' AND NEW.scope_type = 'tenant' THEN
		RAISE EXCEPTION 'guest membership cannot receive tenant-wide delegation' USING ERRCODE = '23514';
	END IF;
	IF NEW.effective_from < now() - interval '2 seconds' OR NEW.effective_from < delegate_from OR (delegate_until IS NOT NULL AND NEW.effective_until > delegate_until) OR (delegate_kind = 'guest' AND NEW.effective_until > delegate_expiry) THEN
		RAISE EXCEPTION 'delegation exceeds membership effective interval' USING ERRCODE = '23514';
	END IF;
	IF NEW.scope_type <> 'tenant' AND NOT EXISTS (
		SELECT 1 FROM membership_organization_assignments a WHERE a.tenant_id = NEW.tenant_id AND a.membership_id = NEW.delegate_membership_id AND a.organization_kind = NEW.scope_type AND a.organization_id::text = NEW.scope_id AND a.status = 'active' AND a.effective_from <= NEW.effective_from AND NEW.effective_until <= coalesce(a.effective_until, 'infinity'::timestamptz)
	) THEN RAISE EXCEPTION 'delegation scope is outside delegate membership' USING ERRCODE = '23514'; END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER role_administration_delegation_guard_trg BEFORE INSERT OR UPDATE ON role_administration_delegations FOR EACH ROW EXECUTE FUNCTION validate_role_administration_delegation();