-- Which files belong to a ticket description or reply, so storage can keep them
-- alive while referenced and refuse premature deletion.
CREATE TABLE IF NOT EXISTS "ticket_blobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL REFERENCES "tickets"("id") ON DELETE CASCADE,
	"comment_id" uuid REFERENCES "ticket_comments"("id") ON DELETE CASCADE,
	"blob_id" text NOT NULL REFERENCES "blobs"("id") ON DELETE CASCADE,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ticket_blobs_ticket_idx" ON "ticket_blobs" ("ticket_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ticket_blobs_blob_idx" ON "ticket_blobs" ("blob_id");
--> statement-breakpoint
-- Backfill files already linked from existing descriptions.
INSERT INTO "ticket_blobs" ("ticket_id", "comment_id", "blob_id")
SELECT DISTINCT t."id", NULL::uuid, m[1]
FROM "tickets" t
JOIN "ticket_boards" b ON b."id" = t."board_id"
CROSS JOIN LATERAL regexp_matches(t."description", '/api/blobs/([A-Za-z0-9._~+=-]{1,128})', 'g') AS m
JOIN "blobs" bl ON bl."id" = m[1] AND bl."workspace_id" = b."workspace_id"
WHERE t."deleted_at" IS NULL AND b."deleted_at" IS NULL;
--> statement-breakpoint
-- Backfill files already linked from live replies.
INSERT INTO "ticket_blobs" ("ticket_id", "comment_id", "blob_id")
SELECT DISTINCT c."ticket_id", c."id", m[1]
FROM "ticket_comments" c
JOIN "tickets" t ON t."id" = c."ticket_id"
JOIN "ticket_boards" b ON b."id" = t."board_id"
CROSS JOIN LATERAL regexp_matches(c."body", '/api/blobs/([A-Za-z0-9._~+=-]{1,128})', 'g') AS m
JOIN "blobs" bl ON bl."id" = m[1] AND bl."workspace_id" = b."workspace_id"
WHERE c."deleted_at" IS NULL AND t."deleted_at" IS NULL AND b."deleted_at" IS NULL;
