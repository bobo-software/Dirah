import type { DocsGuide } from '../../services/DocsMcpService';

export const DIRA_DOCS_INSTRUCTIONS = `Dirah is the team's markdown knowledge base (Postgres-backed virtual paths, not a git working tree).

- Prefer search_docs before inventing APIs, runbooks, or architecture. Hyphens and spaces in ticket ids fold together (PP-B4 matches "PP - B4"). Snippets are plain text (safe to copy into oldString).
- Notes are not pages. Use search_notes, list_notes, and read_note for notes. search_docs, list_tree, and read_file never return notes.
- Kanban boards are notes with kind "kanban". Use read_kanban, then create_kanban_card with a column title or id. title makes a new card; noteId places an existing note. write_note with kind "kanban" creates a board (columns: To do, Doing, Done).
- A note is visible when you wrote it, or when its visibility is workspace. Only the author can edit. Pass hash from read_note on edit_note and write_note. Notes have no file path; use noteId.
- Tickets live on boards with a short key (DIRA); tickets are DIRA-12. Use list_ticket_boards, read_ticket_board, search_tickets (assignee "me" for my work), read_ticket, then create_ticket / update_ticket / comment_ticket. Statuses and groups are passed by name, people by email. Boards: create_ticket_board / update_ticket_board / delete_ticket_board. Columns: save_ticket_status / save_ticket_group (create or edit by name, with position for order), delete_ticket_status / delete_ticket_group (moveTo). Ordering: move_ticket. Cleanup: delete_ticket, and edit_ticket_comment / delete_ticket_comment with the comment id from read_ticket. Confirm deletes with the user first.
- Attach bug screenshots or proof of finished work to a ticket description or reply with attach_ticket_image (base64 PNG/JPEG/GIF/WebP, up to 10 MB; target description, new_comment or comment). For larger images, use create_ticket_image_upload and PUT the file to the returned single-use link (the result includes a curl command). read_ticket lists the description's images and each reply's images; open them with read_image. Remove one with remove_ticket_attachment (pass the blobId); the stored file is detached, not deleted, and a reply that was only that image is deleted.
- Images and files in tickets, notes, and pages are linked as /api/blobs/<id> and listed in the attachments field of read_ticket, read_note, and read_file. Open one with read_image (url or blobId) to see it; you cannot fetch those links directly.
- Media assets (images, video, audio, 3D models: GLB/FBX/OBJ/.blend) are tree nodes with a file extension in their path (refs/characters/hero.png); folders group them. To store a file from your machine: upload_asset (base64, up to 10 MB) or, for anything bigger, create_asset_upload then PUT the raw file to the returned link (curl -T). Don't paste huge base64. import_asset is only for public https URLs. A 3D model's preview is a 4-view turnaround; get_asset_urls gives a referenceUrl (the turnaround for models) to hand to generators. For AI image/video generation: search_assets (query, role, tags, folder) → get_asset to look at the preview (image, video contact sheet, or audio waveform) → get_asset_urls for the references you chose, and pass those temporary https links to the generator. Links expire (default 1 hour), so get fresh ones for each run instead of storing them. Save outputs with import_asset into a folder, with generation {model, prompt, sourceAssetIds}. After looking at an untagged asset, describe and tag it with update_asset so it can be found later.
- Link notes with [[Label|noteId]] in note content; every note row includes a ready-made link field. [[Title]] also works but breaks on rename. read_note returns backlinks: notes that link to it.
- For a list with a note per item ("list books, each with a note to write in"), call create_linked_notes once instead of write_note per item.
- Prefer path (e.g. docs/api/auth.md) over UUIDs for pages.
- Omit workspace / workspaceId when this token has exactly one allowlisted workspace. Otherwise pass workspace as a slug or name from list_workspaces.
- Pass hash from read_file on edit_file / write_file to avoid clobbering (409 HASH_MISMATCH). Use edit_file patches or append for several changes on one hash; the response hash is enough for the next call — do not re-read unless a patch failed.
- Prefer one ## Status block per plan/progress note. After shipping, update that block; do not maintain a second "Shipped behaviour" list unless it is the same section.
- write_file may warn when a new path is not linked from the workspace index (startAt). Add a link yourself; the tool does not edit the index.
- Use list_tree prefix/depth instead of dumping the whole tree. Use read_file startLine/maxLines for large notes.`;

const MAX_GUIDE_WORKSPACES = 20;

export function buildDynamicInstructions(guide: DocsGuide): string {
  if (!guide.workspaces.length) {
    return `${DIRA_DOCS_INSTRUCTIONS}\n\nNo workspaces are reachable for this token yet — check Settings → MCP.`;
  }
  const all = guide.workspaceScope !== 'selected';
  const shown = guide.workspaces.slice(0, MAX_GUIDE_WORKSPACES);
  const lines = shown.map((ws) => {
    const marker = ws.default ? ' (default)' : '';
    const startAt = ws.startAt ? ` — start at ${ws.startAt}` : '';
    return `- ${ws.slug}${marker}${startAt}`;
  });
  const hidden = guide.workspaces.length - shown.length;
  if (hidden > 0) {
    lines.push(`- …and ${hidden} more (call list_workspaces for the full list)`);
  }
  const header = all
    ? `This token can reach every workspace its user can access (${guide.workspaces.length}), including workspaces they join later. Encrypted workspaces and workspaces with MCP switched off stay excluded.`
    : 'Workspaces allowlisted for this token:';
  return `${DIRA_DOCS_INSTRUCTIONS}\n\n${header}\n${lines.join('\n')}`;
}
