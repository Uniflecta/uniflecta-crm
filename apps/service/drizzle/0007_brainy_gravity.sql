DROP INDEX "actors_subject_id_uq";--> statement-breakpoint
ALTER TABLE "policy_revisions" ADD CONSTRAINT "policy_revisions_definition_object_ck" CHECK (jsonb_typeof("policy_revisions"."definition") = 'object');--> statement-breakpoint
ALTER TABLE "service_identities" ADD CONSTRAINT "service_identities_scopes_array_ck" CHECK (jsonb_typeof("service_identities"."scopes") = 'array');