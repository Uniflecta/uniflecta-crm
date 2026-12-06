CREATE TABLE "identity_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"secret_hash" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_invitations_status_ck" CHECK ("identity_invitations"."status" IN ('pending', 'accepted', 'expired', 'revoked')),
	CONSTRAINT "identity_invitations_hash_ck" CHECK ("identity_invitations"."secret_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "identity_invitations_version_positive_ck" CHECK ("identity_invitations"."version" > 0),
	CONSTRAINT "identity_invitations_terminal_time_ck" CHECK (
      ("identity_invitations"."status" = 'accepted') = ("identity_invitations"."accepted_at" IS NOT NULL)
      AND ("identity_invitations"."status" = 'revoked') = ("identity_invitations"."revoked_at" IS NOT NULL)
    )
);
--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_memberships_tenant_id_id_actor_uq" ON "tenant_memberships" USING btree ("tenant_id","id","actor_id");
--> statement-breakpoint
ALTER TABLE "identity_invitations" ADD CONSTRAINT "identity_invitations_membership_target_fk" FOREIGN KEY ("tenant_id","membership_id","actor_id") REFERENCES "public"."tenant_memberships"("tenant_id","id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_invitations" ADD CONSTRAINT "identity_invitations_creator_fk" FOREIGN KEY ("tenant_id","created_by_actor_id") REFERENCES "public"."tenant_memberships"("tenant_id","actor_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "identity_invitations_tenant_id_id_uq" ON "identity_invitations" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "identity_invitations_pending_membership_uq" ON "identity_invitations" USING btree ("tenant_id","membership_id") WHERE "identity_invitations"."status" = 'pending';--> statement-breakpoint