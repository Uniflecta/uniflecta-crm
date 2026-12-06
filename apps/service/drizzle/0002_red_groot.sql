DROP INDEX "account_addresses_primary_uq";--> statement-breakpoint
DROP INDEX "contact_account_affiliations_current_primary_uq";--> statement-breakpoint
DROP INDEX "contact_addresses_primary_uq";--> statement-breakpoint
DROP INDEX "contact_emails_per_contact_uq";--> statement-breakpoint
DROP INDEX "contact_emails_primary_uq";--> statement-breakpoint
DROP INDEX "contact_phones_per_contact_uq";--> statement-breakpoint
DROP INDEX "contact_phones_primary_uq";--> statement-breakpoint
CREATE UNIQUE INDEX "account_addresses_primary_uq" ON "account_addresses" USING btree ("tenant_id","account_id") WHERE "account_addresses"."is_primary" AND "account_addresses"."archived_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_account_affiliations_current_primary_uq" ON "contact_account_affiliations" USING btree ("tenant_id","contact_id") WHERE "contact_account_affiliations"."is_primary" AND "contact_account_affiliations"."valid_to" IS NULL AND "contact_account_affiliations"."archived_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_addresses_primary_uq" ON "contact_addresses" USING btree ("tenant_id","contact_id") WHERE "contact_addresses"."is_primary" AND "contact_addresses"."archived_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_emails_per_contact_uq" ON "contact_emails" USING btree ("tenant_id","contact_id","normalized_email") WHERE "contact_emails"."archived_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_emails_primary_uq" ON "contact_emails" USING btree ("tenant_id","contact_id") WHERE "contact_emails"."is_primary" AND "contact_emails"."archived_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_phones_per_contact_uq" ON "contact_phones" USING btree ("tenant_id","contact_id","normalized_phone_number") WHERE "contact_phones"."archived_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_phones_primary_uq" ON "contact_phones" USING btree ("tenant_id","contact_id") WHERE "contact_phones"."is_primary" AND "contact_phones"."archived_at" IS NULL;