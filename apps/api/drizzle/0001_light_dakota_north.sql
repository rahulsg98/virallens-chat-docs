ALTER TABLE "document_versions" ADD COLUMN "stage" text;--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "locked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "processed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "document_versions_queue_idx" ON "document_versions" USING btree ("status","created_at");