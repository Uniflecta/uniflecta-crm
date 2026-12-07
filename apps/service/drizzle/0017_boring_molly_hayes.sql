ALTER TABLE "teams" ADD COLUMN "parent_team_id" uuid;
--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "effective_from" timestamp with time zone DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "effective_until" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "business_units" ADD COLUMN "effective_from" timestamp with time zone DEFAULT now() NOT NULL;
--> statement-breakpoint
ALTER TABLE "business_units" ADD COLUMN "effective_until" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "business_units" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "business_units" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
--> statement-breakpoint
CREATE TABLE "departments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "name" text NOT NULL,
  "parent_department_id" uuid,
  "status" text DEFAULT 'active' NOT NULL,
  "effective_from" timestamp with time zone DEFAULT now() NOT NULL,
  "effective_until" timestamp with time zone,
  "version" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "departments_status_ck" CHECK ("status" IN ('active', 'retired')),
  CONSTRAINT "departments_not_own_parent_ck" CHECK ("parent_department_id" IS NULL OR "parent_department_id" <> "id"),
  CONSTRAINT "departments_effective_period_ck" CHECK ("effective_until" IS NULL OR "effective_until" > "effective_from"),
  CONSTRAINT "departments_version_positive_ck" CHECK ("version" > 0),
  CONSTRAINT "departments_name_nonempty_ck" CHECK (length(trim("name")) > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "departments_tenant_id_id_uq" ON "departments" ("tenant_id", "id");
--> statement-breakpoint
CREATE UNIQUE INDEX "departments_tenant_name_uq" ON "departments" ("tenant_id", "name");
--> statement-breakpoint
ALTER TABLE "departments" ADD CONSTRAINT "departments_parent_same_tenant_fk" FOREIGN KEY ("tenant_id", "parent_department_id") REFERENCES "departments"("tenant_id", "id");
--> statement-breakpoint
CREATE TABLE "territories" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "name" text NOT NULL,
  "parent_territory_id" uuid,
  "status" text DEFAULT 'active' NOT NULL,
  "effective_from" timestamp with time zone DEFAULT now() NOT NULL,
  "effective_until" timestamp with time zone,
  "version" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "territories_status_ck" CHECK ("status" IN ('active', 'retired')),
  CONSTRAINT "territories_not_own_parent_ck" CHECK ("parent_territory_id" IS NULL OR "parent_territory_id" <> "id"),
  CONSTRAINT "territories_effective_period_ck" CHECK ("effective_until" IS NULL OR "effective_until" > "effective_from"),
  CONSTRAINT "territories_version_positive_ck" CHECK ("version" > 0),
  CONSTRAINT "territories_name_nonempty_ck" CHECK (length(trim("name")) > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "territories_tenant_id_id_uq" ON "territories" ("tenant_id", "id");
--> statement-breakpoint
CREATE UNIQUE INDEX "territories_tenant_name_uq" ON "territories" ("tenant_id", "name");
--> statement-breakpoint
INSERT INTO "territories" ("id", "tenant_id", "name", "status")
SELECT DISTINCT a."territory_id", a."tenant_id", 'Legacy territory ' || a."territory_id"::text, 'retired'
FROM "accounts" a
WHERE a."territory_id" IS NOT NULL
ON CONFLICT ("id") DO UPDATE SET "tenant_id" = EXCLUDED."tenant_id"
WHERE "territories"."tenant_id" = EXCLUDED."tenant_id";
--> statement-breakpoint
ALTER TABLE "territories" ADD CONSTRAINT "territories_parent_same_tenant_fk" FOREIGN KEY ("tenant_id", "parent_territory_id") REFERENCES "territories"("tenant_id", "id");
--> statement-breakpoint
CREATE TABLE "organization_reporting_relationships" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "manager_membership_id" uuid NOT NULL,
  "manager_actor_id" uuid NOT NULL,
  "report_membership_id" uuid NOT NULL,
  "report_actor_id" uuid NOT NULL,
  "effective_from" timestamp with time zone NOT NULL,
  "effective_until" timestamp with time zone,
  "status" text DEFAULT 'active' NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "organization_reporting_distinct_actors_ck" CHECK ("manager_actor_id" <> "report_actor_id"),
  CONSTRAINT "organization_reporting_effective_period_ck" CHECK ("effective_until" IS NULL OR "effective_until" > "effective_from"),
  CONSTRAINT "organization_reporting_status_ck" CHECK ("status" IN ('active', 'ended')),
  CONSTRAINT "organization_reporting_version_positive_ck" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "organization_reporting_relationships_tenant_id_id_uq" ON "organization_reporting_relationships" ("tenant_id", "id");
--> statement-breakpoint
CREATE INDEX "organization_reporting_manager_idx" ON "organization_reporting_relationships" ("tenant_id", "manager_membership_id", "status", "effective_from");
--> statement-breakpoint
CREATE INDEX "organization_reporting_report_idx" ON "organization_reporting_relationships" ("tenant_id", "report_membership_id", "status", "effective_from");
--> statement-breakpoint
ALTER TABLE "organization_reporting_relationships" ADD CONSTRAINT "organization_reporting_manager_membership_fk" FOREIGN KEY ("tenant_id", "manager_membership_id", "manager_actor_id") REFERENCES "tenant_memberships"("tenant_id", "id", "actor_id");
--> statement-breakpoint
ALTER TABLE "organization_reporting_relationships" ADD CONSTRAINT "organization_reporting_report_membership_fk" FOREIGN KEY ("tenant_id", "report_membership_id", "report_actor_id") REFERENCES "tenant_memberships"("tenant_id", "id", "actor_id");
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_territory_same_tenant_fk" FOREIGN KEY ("tenant_id", "territory_id") REFERENCES "territories"("tenant_id", "id");
--> statement-breakpoint
CREATE INDEX "teams_tenant_parent_idx" ON "teams" ("tenant_id", "parent_team_id");
--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_parent_same_tenant_fk" FOREIGN KEY ("tenant_id", "parent_team_id") REFERENCES "teams"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_effective_period_ck" CHECK ("effective_until" IS NULL OR "effective_until" > "effective_from");
--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_version_positive_ck" CHECK ("version" > 0);
--> statement-breakpoint
ALTER TABLE "business_units" ADD CONSTRAINT "business_units_effective_period_ck" CHECK ("effective_until" IS NULL OR "effective_until" > "effective_from");
--> statement-breakpoint
ALTER TABLE "business_units" ADD CONSTRAINT "business_units_version_positive_ck" CHECK ("version" > 0);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_organization_hierarchy_cycle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  cycle_found boolean;
  table_name text := TG_TABLE_NAME;
  id_column text;
  parent_column text;
  parent_id uuid;
  prior_status text;
BEGIN
  -- A transaction-scoped advisory lock serializes hierarchy edits, including
  -- edits to disjoint roots which could otherwise jointly create a cycle.
  PERFORM pg_advisory_xact_lock(hashtext(TG_TABLE_NAME), hashtext(NEW.tenant_id::text));
  IF table_name = 'business_units' THEN id_column := 'id'; parent_column := 'parent_business_unit_id';
  ELSIF table_name = 'teams' THEN id_column := 'id'; parent_column := 'parent_team_id';
  ELSIF table_name = 'departments' THEN id_column := 'id'; parent_column := 'parent_department_id';
  ELSE id_column := 'id'; parent_column := 'parent_territory_id'; END IF;
  parent_id := (to_jsonb(NEW) ->> parent_column)::uuid;
  prior_status := to_jsonb(OLD) ->> 'status';
  IF TG_OP = 'UPDATE' AND NEW.status = 'retired' AND prior_status IS DISTINCT FROM 'retired' THEN
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I c WHERE c.tenant_id = $1 AND c.%I = $2 AND c.status = ''active'')', table_name, parent_column)
      INTO cycle_found USING NEW.tenant_id, NEW.id;
    IF cycle_found THEN RAISE EXCEPTION 'organization node with active children cannot be retired' USING ERRCODE = '23514'; END IF;
  END IF;
  IF parent_id IS NOT NULL AND NEW.status = 'active' THEN
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE tenant_id = $1 AND id = $2 AND status <> ''active'')', table_name)
      INTO cycle_found USING NEW.tenant_id, parent_id;
    IF cycle_found THEN RAISE EXCEPTION 'retired organization node cannot be a parent' USING ERRCODE = '23514'; END IF;
  END IF;
  IF parent_id IS NULL THEN RETURN NEW; END IF;
  EXECUTE format(
    'WITH RECURSIVE ancestors(id, parent_id, path) AS (
       SELECT %I, %I, ARRAY[%I]::uuid[] FROM %I WHERE tenant_id = $1 AND %I = $2
       UNION ALL
       SELECT p.%I, p.%I, a.path || p.%I
      FROM %I p JOIN ancestors a ON p.tenant_id = $1 AND p.%I = a.parent_id
       WHERE NOT p.%I = ANY(a.path)
     ) SELECT EXISTS (SELECT 1 FROM ancestors WHERE id = $3)',
    id_column, parent_column, id_column, table_name, id_column,
    id_column, parent_column, id_column, table_name, id_column, id_column
  ) INTO cycle_found USING NEW.tenant_id, parent_id, NEW.id;
  IF cycle_found THEN RAISE EXCEPTION 'organization hierarchy cycle rejected' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "business_units_hierarchy_cycle_trg" BEFORE INSERT OR UPDATE OF parent_business_unit_id, status ON "business_units" FOR EACH ROW EXECUTE FUNCTION prevent_organization_hierarchy_cycle();
--> statement-breakpoint
CREATE TRIGGER "teams_hierarchy_cycle_trg" BEFORE INSERT OR UPDATE OF parent_team_id, status ON "teams" FOR EACH ROW EXECUTE FUNCTION prevent_organization_hierarchy_cycle();
--> statement-breakpoint
CREATE TRIGGER "departments_hierarchy_cycle_trg" BEFORE INSERT OR UPDATE OF parent_department_id, status ON "departments" FOR EACH ROW EXECUTE FUNCTION prevent_organization_hierarchy_cycle();
--> statement-breakpoint
CREATE TRIGGER "territories_hierarchy_cycle_trg" BEFORE INSERT OR UPDATE OF parent_territory_id, status ON "territories" FOR EACH ROW EXECUTE FUNCTION prevent_organization_hierarchy_cycle();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_reporting_relationship_cycle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cycle_found boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('organization_reporting_relationships'), hashtext(NEW.tenant_id::text));
  WITH RECURSIVE reports(membership_id, path) AS (
    SELECT NEW.report_membership_id, ARRAY[NEW.report_membership_id]::uuid[]
    UNION ALL
    SELECT r.report_membership_id, reports.path || r.report_membership_id
    FROM organization_reporting_relationships r
    JOIN reports ON r.manager_membership_id = reports.membership_id
    WHERE r.tenant_id = NEW.tenant_id AND r.status = 'active' AND r.id <> NEW.id
      AND NOT r.report_membership_id = ANY(reports.path)
  )
  SELECT EXISTS (SELECT 1 FROM reports WHERE membership_id = NEW.manager_membership_id) INTO cycle_found;
  IF cycle_found THEN RAISE EXCEPTION 'organization reporting cycle rejected' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "organization_reporting_cycle_trg" BEFORE INSERT OR UPDATE OF manager_membership_id, report_membership_id, status, effective_from, effective_until ON "organization_reporting_relationships" FOR EACH ROW EXECUTE FUNCTION prevent_reporting_relationship_cycle();
