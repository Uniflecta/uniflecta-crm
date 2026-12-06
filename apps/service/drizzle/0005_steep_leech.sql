ALTER TABLE "team_memberships" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_memberships" ADD COLUMN "effective_from" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "team_memberships" ADD COLUMN "effective_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "team_memberships" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "business_units" ADD CONSTRAINT "business_units_status_ck" CHECK ("business_units"."status" IN ('active', 'retired'));--> statement-breakpoint
ALTER TABLE "team_memberships" ADD CONSTRAINT "team_memberships_status_ck" CHECK ("team_memberships"."status" IN ('active', 'suspended', 'expired', 'revoked'));--> statement-breakpoint
ALTER TABLE "team_memberships" ADD CONSTRAINT "team_memberships_effective_period_ck" CHECK ("team_memberships"."effective_until" IS NULL OR "team_memberships"."effective_until" > "team_memberships"."effective_from");--> statement-breakpoint
ALTER TABLE "team_memberships" ADD CONSTRAINT "team_memberships_version_positive_ck" CHECK ("team_memberships"."version" > 0);--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_status_ck" CHECK ("teams"."status" IN ('active', 'retired'));