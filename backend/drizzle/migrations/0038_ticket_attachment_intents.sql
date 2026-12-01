-- Single-use upload links for images attached to a ticket description or reply.
CREATE TABLE IF NOT EXISTS "ticket_attachment_intents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"token_id" uuid,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
	"ticket_id" uuid NOT NULL REFERENCES "tickets"("id") ON DELETE CASCADE,
	"target" text NOT NULL,
	"comment_id" uuid REFERENCES "ticket_comments"("id") ON DELETE CASCADE,
	"filename" text NOT NULL,
	"caption" text,
	"body" text,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"blob_id" text,
	"result_comment_id" uuid REFERENCES "ticket_comments"("id") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ticket_attachment_intents_expires_idx" ON "ticket_attachment_intents" ("expires_at") WHERE "used_at" IS NULL;
