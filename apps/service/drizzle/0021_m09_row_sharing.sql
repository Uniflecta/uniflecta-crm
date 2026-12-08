ALTER TABLE "access_grants" ADD COLUMN "performed_by_actor_id" uuid;
--> statement-breakpoint
ALTER TABLE "access_grants" ADD COLUMN "delegation_id" uuid;
--> statement-breakpoint
UPDATE "access_grants" SET "status" = 'revoked', "version" = "version" + 1 WHERE "status" = 'active' AND ("resource_id" IS NULL OR "granted_by_actor_id" IS NULL OR "effective_until" IS NULL OR "effective_until" - "effective_from" > interval '90 days');
--> statement-breakpoint
UPDATE "access_grants" SET "performed_by_actor_id" = "granted_by_actor_id" WHERE "performed_by_actor_id" IS NULL AND "granted_by_actor_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_performer_fk" FOREIGN KEY ("tenant_id", "performed_by_actor_id") REFERENCES "tenant_memberships"("tenant_id", "actor_id");
--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_delegation_fk" FOREIGN KEY ("tenant_id", "delegation_id") REFERENCES "role_administration_delegations"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_exact_scope_ck" CHECK ("status" <> 'active' OR ("resource_id" IS NOT NULL AND "granted_by_actor_id" IS NOT NULL AND "performed_by_actor_id" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_bounded_period_ck" CHECK ("status" <> 'active' OR ("effective_until" IS NOT NULL AND "effective_until" > "effective_from" AND "effective_until" - "effective_from" <= interval '90 days'));
--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_attribution_ck" CHECK ("status" <> 'active' OR (("delegation_id" IS NULL AND "granted_by_actor_id" = "performed_by_actor_id") OR ("delegation_id" IS NOT NULL AND "granted_by_actor_id" <> "performed_by_actor_id")));
--> statement-breakpoint
ALTER TABLE "role_administration_delegations" DROP CONSTRAINT "role_administration_delegations_capabilities_ck";
--> statement-breakpoint
ALTER TABLE "role_administration_delegations" ADD CONSTRAINT "role_administration_delegations_capabilities_ck" CHECK (cardinality("capabilities") > 0 AND "capabilities" <@ ARRAY['role.assign', 'role.revoke', 'delegation.create', 'delegation.revoke', 'access_grant.create', 'access_grant.revoke']::text[]);
--> statement-breakpoint
CREATE INDEX "access_grants_resource_lookup_idx" ON "access_grants" USING btree ("tenant_id", "resource_type", "resource_id", "action", "status", "effective_until");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION validate_active_access_grant() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE recipient_status text; recipient_actor_status text; recipient_type text; recipient_expiry timestamptz; recipient_from timestamptz; recipient_until timestamptz;
DECLARE grantor_status text; grantor_actor_status text; performer_status text; performer_actor_status text; required_capability text;
DECLARE delegation record;
BEGIN
	IF TG_OP = 'UPDATE' THEN
		IF OLD.status <> 'active' AND NEW.status = 'active' THEN RAISE EXCEPTION 'revoked or expired access grant cannot be reactivated' USING ERRCODE = '23514'; END IF;
		IF NEW.tenant_id <> OLD.tenant_id OR NEW.membership_id <> OLD.membership_id OR NEW.resource_type <> OLD.resource_type OR
			NEW.resource_id IS DISTINCT FROM OLD.resource_id OR NEW.action <> OLD.action OR NEW.granted_by_actor_id IS DISTINCT FROM OLD.granted_by_actor_id OR
			NEW.performed_by_actor_id IS DISTINCT FROM OLD.performed_by_actor_id OR NEW.delegation_id IS DISTINCT FROM OLD.delegation_id OR
			NEW.effective_from <> OLD.effective_from OR NEW.effective_until > OLD.effective_until THEN
			RAISE EXCEPTION 'access grant identity and attribution are immutable' USING ERRCODE = '23514';
		END IF;
	END IF;
	IF NEW.status <> 'active' THEN RETURN NEW; END IF;
	PERFORM pg_advisory_xact_lock(hashtext('access_grants'), hashtext(NEW.tenant_id::text));
	SELECT m.status, a.status, m.membership_type, m.guest_expires_at, m.effective_from, m.effective_until
	INTO recipient_status, recipient_actor_status, recipient_type, recipient_expiry, recipient_from, recipient_until
	FROM tenant_memberships m JOIN actors a ON a.id = m.actor_id
	WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.membership_id FOR SHARE OF m, a;
	SELECT m.status, a.status INTO grantor_status, grantor_actor_status
	FROM tenant_memberships m JOIN actors a ON a.id = m.actor_id
	WHERE m.tenant_id = NEW.tenant_id AND m.actor_id = NEW.granted_by_actor_id FOR SHARE OF m, a;
	SELECT m.status, a.status INTO performer_status, performer_actor_status
	FROM tenant_memberships m JOIN actors a ON a.id = m.actor_id
	WHERE m.tenant_id = NEW.tenant_id AND m.actor_id = NEW.performed_by_actor_id FOR SHARE OF m, a;
	IF recipient_status IS DISTINCT FROM 'active' OR recipient_actor_status IS DISTINCT FROM 'active' OR
		grantor_status IS DISTINCT FROM 'active' OR grantor_actor_status IS DISTINCT FROM 'active' OR
		performer_status IS DISTINCT FROM 'active' OR performer_actor_status IS DISTINCT FROM 'active' THEN
		RAISE EXCEPTION 'active access grant requires active same-tenant memberships' USING ERRCODE = '23514';
	END IF;
	IF NEW.effective_from < now() - interval '2 seconds' OR NEW.effective_from < recipient_from OR
		(recipient_until IS NOT NULL AND NEW.effective_until > recipient_until) OR
		(recipient_type = 'guest' AND NEW.effective_until > recipient_expiry) THEN
		RAISE EXCEPTION 'access grant exceeds recipient membership interval' USING ERRCODE = '23514';
	END IF;
	IF NEW.delegation_id IS NULL THEN
		IF NEW.granted_by_actor_id <> NEW.performed_by_actor_id THEN RAISE EXCEPTION 'grant actor attribution mismatch' USING ERRCODE = '23514'; END IF;
	ELSE
		required_capability := CASE WHEN TG_OP = 'INSERT' OR OLD.status <> 'active' THEN 'access_grant.create' ELSE 'access_grant.revoke' END;
		SELECT * INTO delegation FROM role_administration_delegations d WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.delegation_id
			AND d.delegator_actor_id = NEW.granted_by_actor_id
			AND d.status = 'active' AND d.effective_from <= NEW.effective_from AND d.effective_until >= NEW.effective_until
			AND d.capabilities @> ARRAY[required_capability]::text[] FOR SHARE;
		IF delegation.delegate_membership_id IS DISTINCT FROM (SELECT id FROM tenant_memberships WHERE tenant_id = NEW.tenant_id AND actor_id = NEW.performed_by_actor_id) THEN
			delegation.id := NULL;
		END IF;
		IF delegation.id IS NULL THEN RAISE EXCEPTION 'grant delegation is not valid for this operation' USING ERRCODE = '23514'; END IF;
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER access_grants_active_guard_trg BEFORE INSERT OR UPDATE ON "access_grants" FOR EACH ROW EXECUTE FUNCTION validate_active_access_grant();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION revoke_delegated_access_grants() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF OLD.status = 'active' AND NEW.status = 'revoked' THEN
		UPDATE access_grants SET status = 'revoked', version = version + 1
		WHERE tenant_id = NEW.tenant_id AND delegation_id = NEW.id AND status = 'active';
	END IF;
	RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER role_delegation_revoke_access_grants_trg AFTER UPDATE OF status ON role_administration_delegations FOR EACH ROW EXECUTE FUNCTION revoke_delegated_access_grants();