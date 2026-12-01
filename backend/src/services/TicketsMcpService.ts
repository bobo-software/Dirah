import { and, eq, gt, isNull, lt } from 'drizzle-orm';

import { HttpError } from '../utils/HttpError';
import { attachmentsIn, isValidBlobId, type BlobAttachment } from '../utils/blobRefs';
import { ticketAttachmentIntents } from '../db/schemas';
import type { BlobService } from './BlobService';
import { MAX_BLOB_BYTES } from './BlobService';
import type { Database } from './AuthService';
import type { DocsMcpService } from './DocsMcpService';
import type { MediaUrlService } from './MediaUrlService';
import {
  MAX_COMMENT_BODY,
  MAX_TICKET_DESCRIPTION,
  type PublicTicket,
  type PublicTicketGroup,
  type PublicTicketStatus,
  type TicketBoardView,
  type TicketDetail,
  type TicketPriority,
  type TicketService,
  type TicketStatusCategory,
} from './TicketService';

type Member = { userId: string; email: string; name: string | null };

export interface TicketRow {
  key: string;
  title: string;
  status: string;
  group: string;
  priority: TicketPriority;
  assignees: string[];
  dueDate: string | null;
  labels: string[];
  commentCount: number;
  url: string;
}

export interface TicketReadResult extends TicketRow {
  board: { key: string; name: string };
  description: string;
  comments: { id: string; author: string | null; body: string; createdAt: Date; attachments: BlobAttachment[] }[];
  /** Images and files linked in the description only. */
  descriptionAttachments: BlobAttachment[];
  /** Images and files linked anywhere in the ticket (description and comments); open them with read_image. */
  attachments: BlobAttachment[];
  activity: { actor: string | null; type: string; data: Record<string, unknown>; createdAt: Date }[];
  createdAt: Date;
  updatedAt: Date;
}

export type TicketSearchRow = Omit<TicketRow, 'group'> & { board: string };

interface Scope {
  workspaceRef?: string;
  defaultWorkspaceId?: string | null;
  /** Told the resolved workspace, so the tool's audit row can record it. */
  onWorkspace?: (workspaceId: string) => void;
}

export interface StatusInput extends Scope {
  board: string;
  name: string;
  rename?: string;
  color?: string;
  category?: TicketStatusCategory;
  position?: number;
}

export interface GroupInput extends Scope {
  board: string;
  name: string;
  rename?: string;
  color?: string;
  position?: number;
}

export interface TicketWriteInput extends Scope {
  title?: string;
  description?: string;
  status?: string;
  group?: string;
  priority?: TicketPriority;
  assignees?: string[];
  dueDate?: string | null;
  labels?: string[];
}

export type TicketImageTarget = 'description' | 'new_comment' | 'comment';

export interface TicketImageInput extends Scope {
  key: string;
  filename: string;
  /** Image bytes, base64 (a data: URL prefix is allowed). */
  data: string;
  caption?: string;
  target?: TicketImageTarget;
  /** Reply to append to, when `target` is "comment". */
  commentId?: string;
  /** Text for a new reply, above the image, when `target` is "new_comment". */
  body?: string;
}

/** Same as TicketImageInput, without the bytes: the agent PUTs them to the returned link. */
export type TicketImageUploadInput = Omit<TicketImageInput, 'data'> & { byteSize?: number };

export interface TicketImageResult {
  key: string;
  blobId: string;
  url: string;
  markdown: string;
  target: TicketImageTarget;
  commentId: string | null;
  ticketUrl: string;
}

const MAX_ACTIVITY = 20;
/** Inline MCP uploads are smaller than the 12 MB blob limit, since base64 adds a third. */
const MAX_INLINE_TICKET_IMAGE_BYTES = 10 * 1024 * 1024;

/** A file name safe to use as alt text and a label: no path, no control characters. */
function cleanFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
  if (!clean) throw new HttpError('filename is required', 400, 'INVALID_FILENAME');
  return clean;
}

/** Markdown alt text can't contain brackets or newlines. */
function cleanAlt(raw: string): string {
  const clean = raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/[[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return clean || 'attachment';
}

/** Puts `markdown` at the end of a description or comment body on its own line. */
function appendMarkdown(current: string, markdown: string): string {
  const body = current.trimEnd();
  return body ? `${body}\n\n${markdown}` : markdown;
}

/** Removes every image/link to `blobId`, or returns null when the body has none. */
function withoutBlob(markdown: string, blobId: string): string | null {
  const escaped = blobId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`!?\\[[^\\]]*\\]\\([^)]*?/api/blobs/${escaped}(?:[?#][^)]*)?\\)`, 'g');
  if (!pattern.test(markdown)) return null;
  pattern.lastIndex = 0;
  return markdown
    .replace(pattern, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodeImage(data: string): Buffer {
  const b64 = data.replace(/^data:[^;,]+;base64,/, '').replace(/\s+/g, '');
  if (!b64 || !/^[A-Za-z0-9+/_-]*={0,2}$/.test(b64)) {
    throw new HttpError('data must be base64', 400, 'INVALID_BASE64');
  }
  const body = Buffer.from(b64, 'base64');
  if (!body.length) throw new HttpError('data is empty', 400, 'EMPTY_BLOB');
  if (body.length > MAX_INLINE_TICKET_IMAGE_BYTES) {
    throw new HttpError(
      `Inline images are limited to ${MAX_INLINE_TICKET_IMAGE_BYTES / (1024 * 1024)} MB`,
      413,
      'INLINE_TOO_LARGE'
    );
  }
  return body;
}

/** Reads a raw request body, refusing it as soon as it exceeds the blob limit. */
async function readImageBody(source: AsyncIterable<Buffer | Uint8Array | string>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of source) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_BLOB_BYTES) {
      throw new HttpError(`Image is larger than ${MAX_BLOB_BYTES / (1024 * 1024)} MB`, 413, 'BLOB_TOO_LARGE');
    }
    chunks.push(buffer);
  }
  if (total === 0) throw new HttpError('Empty blob', 400, 'EMPTY_BLOB');
  return Buffer.concat(chunks, total);
}

/**
 * MCP face of tickets. Agents refer to boards by key (DIRA), tickets by key
 * (DIRA-12), statuses and groups by name, and people by email — never UUIDs.
 */
export class TicketsMcpService {
  constructor(
    private readonly tickets: TicketService,
    private readonly docs: DocsMcpService,
    private readonly blobs: BlobService,
    private readonly database: Database,
    private readonly mediaUrls: MediaUrlService,
    private readonly options: { appPublicUrl?: string; uploadLinkTtlSeconds?: number } = {}
  ) {}

  recordAudit(entry: Parameters<DocsMcpService['recordAudit']>[0]): Promise<void> {
    return this.docs.recordAudit(entry);
  }

  ticketUrl(workspaceId: string, boardId: string, key: string): string {
    const origin = (this.options.appPublicUrl ?? '').replace(/\/$/, '') || 'http://localhost:5181';
    return `${origin}/w/${workspaceId}/tickets/${boardId}?ticket=${encodeURIComponent(key)}`;
  }

  async listBoards(userId: string, tokenId: string | null, scope: Scope) {
    const workspaceId = await this.workspace(userId, tokenId, scope, false);
    const boards = await this.tickets.listBoards(userId, workspaceId);
    return boards.map((board) => ({
      key: board.key,
      name: board.name,
      description: board.description,
      ticketCount: board.ticketCount,
      openCount: board.openCount,
    }));
  }

  async readBoard(userId: string, tokenId: string | null, input: Scope & { board: string; state?: 'open' | 'all' }) {
    const workspaceId = await this.workspace(userId, tokenId, input, false);
    const view = await this.tickets.findBoardByKey(userId, workspaceId, input.board);
    const members = await this.tickets.members(userId, workspaceId);
    const doneIds = new Set(view.statuses.filter((status) => status.category === 'done').map((status) => status.id));
    const tickets = input.state === 'all' ? view.tickets : view.tickets.filter((ticket) => !doneIds.has(ticket.statusId));
    return {
      board: { key: view.board.key, name: view.board.name, description: view.board.description },
      statuses: view.statuses.map((status) => ({ name: status.name, category: status.category })),
      groups: view.groups.map((group) => group.name),
      tickets: tickets.map((ticket) => this.toRow(workspaceId, ticket, view.statuses, view.groups, members)),
    };
  }

  async search(
    userId: string,
    tokenId: string | null,
    input: Scope & {
      q?: string;
      board?: string;
      status?: string;
      assignee?: string;
      state?: TicketStatusCategory | 'open';
      limit?: number;
    }
  ): Promise<TicketSearchRow[]> {
    const workspaceId = await this.workspace(userId, tokenId, input, false);
    const members = await this.tickets.members(userId, workspaceId);
    const boardId = input.board ? (await this.tickets.findBoardByKey(userId, workspaceId, input.board)).board.id : undefined;
    const assigneeId = input.assignee
      ? input.assignee.trim().toLowerCase() === 'me'
        ? userId
        : this.memberIds(members, [input.assignee])[0]
      : undefined;
    const results = await this.tickets.search(userId, workspaceId, {
      q: input.q,
      boardId,
      assigneeId,
      state: input.state,
      statusName: input.status,
      limit: input.limit,
    });
    return results.map((ticket) => ({
      key: ticket.key,
      title: ticket.title,
      status: ticket.statusName,
      priority: ticket.priority,
      assignees: this.memberLabels(members, ticket.assigneeIds),
      dueDate: ticket.dueDate,
      labels: ticket.labels,
      commentCount: ticket.commentCount,
      board: ticket.boardName,
      url: this.ticketUrl(workspaceId, ticket.boardId, ticket.key),
    }));
  }

  async readTicket(userId: string, tokenId: string | null, input: Scope & { key: string }): Promise<TicketReadResult> {
    const workspaceId = await this.workspace(userId, tokenId, input, false);
    return this.read(userId, workspaceId, input.key);
  }

  async createTicket(
    userId: string,
    tokenId: string | null,
    input: TicketWriteInput & { board: string; title: string }
  ): Promise<TicketReadResult> {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const view = await this.tickets.findBoardByKey(userId, workspaceId, input.board);
    const members = await this.tickets.members(userId, workspaceId);
    const ticket = await this.tickets.createTicket(userId, view.board.id, {
      title: input.title,
      description: input.description,
      statusId: input.status ? this.pick(view.statuses, input.status, 'status').id : undefined,
      groupId: input.group ? this.pick(view.groups, input.group, 'group').id : undefined,
      priority: input.priority,
      dueDate: input.dueDate,
      labels: input.labels,
      assigneeIds: input.assignees ? this.memberIds(members, input.assignees) : undefined,
    });
    return this.read(userId, workspaceId, ticket.key);
  }

  async updateTicket(
    userId: string,
    tokenId: string | null,
    input: TicketWriteInput & { key: string }
  ): Promise<TicketReadResult> {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const detail = await this.tickets.getTicketByKey(userId, workspaceId, input.key);
    const needsBoard = input.status !== undefined || input.group !== undefined;
    const view = needsBoard ? await this.tickets.getBoard(userId, detail.board.id) : null;
    const members = input.assignees ? await this.tickets.members(userId, workspaceId) : [];
    await this.tickets.patchTicket(userId, detail.ticket.id, {
      title: input.title,
      description: input.description,
      statusId: input.status !== undefined && view ? this.pick(view.statuses, input.status, 'status').id : undefined,
      groupId: input.group !== undefined && view ? this.pick(view.groups, input.group, 'group').id : undefined,
      priority: input.priority,
      dueDate: input.dueDate,
      labels: input.labels,
      assigneeIds: input.assignees ? this.memberIds(members, input.assignees) : undefined,
    });
    return this.read(userId, workspaceId, detail.ticket.key);
  }

  async comment(userId: string, tokenId: string | null, input: Scope & { key: string; body: string }) {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const detail = await this.tickets.getTicketByKey(userId, workspaceId, input.key);
    const comment = await this.tickets.addComment(userId, detail.ticket.id, input.body);
    return {
      key: detail.ticket.key,
      comment: { id: comment.id, body: comment.body, createdAt: comment.createdAt },
      url: this.ticketUrl(workspaceId, detail.board.id, detail.ticket.key),
    };
  }

  /**
   * Uploads an image and appends it to the ticket's description, a new reply,
   * or an existing reply. Ticket attachments are markdown links to workspace
   * blobs, the same shape the web editor writes.
   */
  async attachImage(userId: string, tokenId: string | null, input: TicketImageInput): Promise<TicketImageResult> {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const detail = await this.tickets.getTicketByKey(userId, workspaceId, input.key);
    return this.storeAndAttach({
      userId,
      workspaceId,
      detail,
      filename: input.filename,
      caption: input.caption,
      target: input.target ?? 'description',
      commentId: input.commentId,
      body: input.body,
      bytes: decodeImage(input.data),
    });
  }

  /**
   * A single-use link for a screenshot too large to send base64. The intent
   * records where the image goes; PUTting the bytes to the link attaches it.
   */
  async createImageUpload(userId: string, tokenId: string | null, input: TicketImageUploadInput) {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const detail = await this.tickets.getTicketByKey(userId, workspaceId, input.key);
    const target = input.target ?? 'description';
    this.attachmentTarget(userId, detail, target, input.commentId);
    if (input.byteSize !== undefined && input.byteSize > MAX_BLOB_BYTES) {
      throw new HttpError(`Image is larger than ${MAX_BLOB_BYTES / (1024 * 1024)} MB`, 413, 'BLOB_TOO_LARGE');
    }
    const filename = cleanFilename(input.filename);
    const ttl = this.options.uploadLinkTtlSeconds ?? 900;
    const [intent] = await this.database
      .insert(ticketAttachmentIntents)
      .values({
        userId,
        tokenId,
        workspaceId,
        ticketId: detail.ticket.id,
        target,
        commentId: target === 'comment' ? (input.commentId ?? null) : null,
        filename,
        caption: input.caption === undefined ? null : cleanAlt(input.caption),
        body: input.body?.trim() || null,
        expiresAt: new Date(Date.now() + ttl * 1000),
      })
      .returning({ id: ticketAttachmentIntents.id });
    const link = this.mediaUrls.signUpload(intent.id, ttl, '/api/ticket-uploads');
    const quoted = filename.replace(/'/g, `'\\''`);
    return {
      key: detail.ticket.key,
      uploadUrl: link.url,
      method: 'PUT' as const,
      expiresAt: link.expiresAt,
      maxBytes: MAX_BLOB_BYTES,
      singleUse: true,
      curl: `curl --fail -T '${quoted}' '${link.url}'`,
      note: 'Send the raw image bytes as the request body. The link works once; the image is attached when the upload finishes.',
    };
  }

  /** Completes a createImageUpload link: stores the bytes, then attaches them. */
  async completeImageUpload(
    token: string,
    source: AsyncIterable<Buffer | Uint8Array | string>
  ): Promise<TicketImageResult> {
    const auth = { userId: '', tokenId: null as string | null, workspaceId: null as string | null };
    try {
      const intentId = this.mediaUrls.verifyUpload(token);
      if (!intentId) throw new HttpError('This upload link is invalid or has expired', 403, 'UPLOAD_LINK_INVALID');
      const intent = await this.claimImageUpload(intentId);
      if (!intent) {
        throw new HttpError('This upload link was already used or has expired; ask for a new one', 410, 'UPLOAD_LINK_USED');
      }
      auth.userId = intent.userId;
      auth.tokenId = intent.tokenId;
      auth.workspaceId = intent.workspaceId;
      await this.docs.requireWorkspaceAccess(intent.userId, intent.tokenId, intent.workspaceId, true);
      const detail = await this.tickets.getTicket(intent.userId, intent.ticketId);
      if (detail.board.workspaceId !== intent.workspaceId) {
        throw new HttpError('Ticket not found', 404, 'TICKET_NOT_FOUND');
      }
      const bytes = await readImageBody(source);
      const result = await this.storeAndAttach({
        userId: intent.userId,
        workspaceId: intent.workspaceId,
        detail,
        filename: intent.filename,
        caption: intent.caption ?? undefined,
        target: intent.target as TicketImageTarget,
        commentId: intent.commentId ?? undefined,
        body: intent.body ?? undefined,
        bytes,
      });
      await this.database
        .update(ticketAttachmentIntents)
        .set({ blobId: result.blobId, resultCommentId: result.commentId })
        .where(eq(ticketAttachmentIntents.id, intent.id));
      void this.recordAudit({
        userId: intent.userId,
        tokenId: intent.tokenId,
        workspaceId: intent.workspaceId,
        tool: 'create_ticket_image_upload:put',
        outcome: 'ok',
      });
      return result;
    } catch (error) {
      if (auth.userId) {
        void this.recordAudit({
          userId: auth.userId,
          tokenId: auth.tokenId,
          workspaceId: auth.workspaceId,
          tool: 'create_ticket_image_upload:put',
          outcome: (error as HttpError).code ?? 'error',
        });
      }
      throw error;
    }
  }

  /**
   * Removes every link to `blobId` from the ticket description or one reply.
   * The stored file stays in the workspace; it is just no longer attached.
   */
  async removeAttachment(
    userId: string,
    tokenId: string | null,
    input: Scope & { key: string; blobId: string; target?: 'description' | 'comment'; commentId?: string }
  ) {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const detail = await this.tickets.getTicketByKey(userId, workspaceId, input.key);
    if (!isValidBlobId(input.blobId)) {
      throw new HttpError('blobId must be the id from read_ticket', 400, 'INVALID_BLOB_REF');
    }
    const target = input.target ?? 'description';

    if (target === 'comment') {
      const existing = input.commentId
        ? detail.comments.find((comment) => comment.id === input.commentId)
        : undefined;
      if (!existing) {
        throw new HttpError(`Comment ${input.commentId ?? ''} is not on ${detail.ticket.key}`, 404, 'COMMENT_NOT_FOUND');
      }
      if (existing.authorId !== userId) {
        throw new HttpError('Only the author can edit this comment', 403, 'FORBIDDEN');
      }
      const body = withoutBlob(existing.body, input.blobId);
      if (body === null) {
        throw new HttpError(`That file is not in comment ${existing.id}`, 404, 'ATTACHMENT_NOT_FOUND');
      }
      let commentDeleted = false;
      if (body) {
        await this.tickets.patchComment(userId, existing.id, body);
      } else {
        await this.tickets.removeComment(userId, existing.id);
        commentDeleted = true;
      }
      return {
        key: detail.ticket.key,
        blobId: input.blobId,
        target,
        commentId: existing.id,
        commentDeleted,
        ticketUrl: this.ticketUrl(workspaceId, detail.board.id, detail.ticket.key),
      };
    }

    const body = withoutBlob(detail.ticket.description, input.blobId);
    if (body === null) {
      throw new HttpError(`That file is not in ${detail.ticket.key}`, 404, 'ATTACHMENT_NOT_FOUND');
    }
    await this.tickets.patchTicket(userId, detail.ticket.id, { description: body });
    return {
      key: detail.ticket.key,
      blobId: input.blobId,
      target,
      commentId: null,
      commentDeleted: false,
      ticketUrl: this.ticketUrl(workspaceId, detail.board.id, detail.ticket.key),
    };
  }

  /** Deletes spent and expired ticket upload links. */
  async purgeImageUploads(): Promise<number> {    const removed = await this.database
      .delete(ticketAttachmentIntents)
      .where(lt(ticketAttachmentIntents.expiresAt, new Date(Date.now() - 3600_000)))
      .returning({ id: ticketAttachmentIntents.id });
    return removed.length;
  }

  private async claimImageUpload(intentId: string) {
    const [row] = await this.database
      .update(ticketAttachmentIntents)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(ticketAttachmentIntents.id, intentId),
          isNull(ticketAttachmentIntents.usedAt),
          gt(ticketAttachmentIntents.expiresAt, new Date())
        )
      )
      .returning();
    return row ?? null;
  }

  /** Checks where the image goes and who may edit it, before storing bytes. */
  private attachmentTarget(
    userId: string,
    detail: TicketDetail,
    target: TicketImageTarget,
    commentId?: string
  ) {
    if (target === 'description') return undefined;
    if (target === 'new_comment') return undefined;
    if (target !== 'comment') throw new HttpError(`Unknown attachment target "${target}"`, 400, 'INVALID_TARGET');
    const existing = commentId ? detail.comments.find((comment) => comment.id === commentId) : undefined;
    if (!existing) {
      throw new HttpError(`Comment ${commentId ?? ''} is not on ${detail.ticket.key}`, 404, 'COMMENT_NOT_FOUND');
    }
    if (existing.authorId !== userId) {
      throw new HttpError('Only the author can edit this comment', 403, 'FORBIDDEN');
    }
    return existing;
  }

  /** Shared by the inline and upload-link paths: store the image, then append it. */
  private async storeAndAttach(input: {
    userId: string;
    workspaceId: string;
    detail: TicketDetail;
    filename: string;
    caption?: string;
    target: TicketImageTarget;
    commentId?: string;
    body?: string;
    bytes: Buffer;
  }): Promise<TicketImageResult> {
    const { userId, workspaceId, detail, target } = input;
    const existing = this.attachmentTarget(userId, detail, target, input.commentId);
    const filename = cleanFilename(input.filename);
    const alt = cleanAlt(input.caption ?? filename);
    // The final blob id is a 36-character UUID, so this is the exact length to come.
    const preview = `![${alt}](/api/blobs/${'0'.repeat(36)})`;
    const previewText = input.body?.trim() ? `${input.body.trim()}\n\n${preview}` : preview;
    if (target === 'description') {
      if (appendMarkdown(detail.ticket.description, preview).length > MAX_TICKET_DESCRIPTION) {
        throw new HttpError('The ticket description would be too long for another image', 400, 'DESCRIPTION_TOO_LONG');
      }
    } else if ((target === 'new_comment' ? previewText : appendMarkdown(existing!.body, preview)).length > MAX_COMMENT_BODY) {
      throw new HttpError('The reply would be too long for another image', 400, 'COMMENT_TOO_LONG');
    }

    const blob = await this.blobs.uploadTicketImage(userId, workspaceId, input.bytes);
    const url = `/api/blobs/${blob.id}`;
    const markdown = `![${alt}](${url})`;
    let commentId: string | null = null;
    if (target === 'description') {
      await this.tickets.patchTicket(userId, detail.ticket.id, {
        description: appendMarkdown(detail.ticket.description, markdown),
      });
    } else if (target === 'new_comment') {
      const text = input.body?.trim() ? `${input.body.trim()}\n\n${markdown}` : markdown;
      const comment = await this.tickets.addComment(userId, detail.ticket.id, text);
      commentId = comment.id;
    } else {
      const comment = await this.tickets.patchComment(userId, existing!.id, appendMarkdown(existing!.body, markdown));
      commentId = comment.id;
    }
    return {
      key: detail.ticket.key,
      blobId: blob.id,
      url,
      markdown,
      target,
      commentId,
      ticketUrl: this.ticketUrl(workspaceId, detail.board.id, detail.ticket.key),
    };
  }

  // ---------- boards ----------

  async createBoard(
    userId: string,
    tokenId: string | null,
    input: Scope & { name: string; key?: string; description?: string | null }
  ) {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const view = await this.tickets.createBoard(userId, workspaceId, {
      name: input.name,
      key: input.key,
      description: input.description,
    });
    return this.boardSummary(view);
  }

  async updateBoard(
    userId: string,
    tokenId: string | null,
    input: Scope & { board: string; name?: string; key?: string; description?: string | null }
  ) {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const view = await this.tickets.findBoardByKey(userId, workspaceId, input.board);
    await this.tickets.patchBoard(userId, view.board.id, {
      name: input.name,
      key: input.key,
      description: input.description,
    });
    return this.boardSummary(await this.tickets.getBoard(userId, view.board.id));
  }

  async deleteBoard(userId: string, tokenId: string | null, input: Scope & { board: string }) {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const view = await this.tickets.findBoardByKey(userId, workspaceId, input.board);
    await this.tickets.removeBoard(userId, view.board.id);
    return { deleted: view.board.key, tickets: view.tickets.length };
  }

  // ---------- statuses & groups ----------

  /** Create the status if the name is new, else update it. `position` is its 0-based place in the list. */
  async saveStatus(userId: string, tokenId: string | null, input: StatusInput) {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const view = await this.tickets.findBoardByKey(userId, workspaceId, input.board);
    const existing = this.find(view.statuses, input.name);
    const status = existing
      ? await this.tickets.patchStatus(userId, existing.id, {
          name: input.rename,
          color: input.color,
          category: input.category,
        })
      : await this.tickets.createStatus(userId, view.board.id, {
          name: input.rename ?? input.name,
          color: input.color,
          category: input.category,
        });
    if (input.position !== undefined) {
      const ids = this.placed((await this.tickets.getBoard(userId, view.board.id)).statuses, status.id, input.position);
      await this.tickets.orderStatuses(userId, view.board.id, ids);
    }
    return this.boardSummary(await this.tickets.getBoard(userId, view.board.id));
  }

  async deleteStatus(
    userId: string,
    tokenId: string | null,
    input: Scope & { board: string; name: string; moveTo?: string }
  ) {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const view = await this.tickets.findBoardByKey(userId, workspaceId, input.board);
    const status = this.pick(view.statuses, input.name, 'status');
    const moveTo = input.moveTo ? this.pick(view.statuses, input.moveTo, 'status').id : undefined;
    return this.boardSummary(await this.tickets.removeStatus(userId, status.id, moveTo));
  }

  /** Create the group if the name is new, else update it. `position` is its 0-based place in the list. */
  async saveGroup(userId: string, tokenId: string | null, input: GroupInput) {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const view = await this.tickets.findBoardByKey(userId, workspaceId, input.board);
    const existing = this.find(view.groups, input.name);
    const group = existing
      ? await this.tickets.patchGroup(userId, existing.id, { name: input.rename, color: input.color })
      : await this.tickets.createGroup(userId, view.board.id, { name: input.rename ?? input.name, color: input.color });
    if (input.position !== undefined) {
      const ids = this.placed((await this.tickets.getBoard(userId, view.board.id)).groups, group.id, input.position);
      await this.tickets.orderGroups(userId, view.board.id, ids);
    }
    return this.boardSummary(await this.tickets.getBoard(userId, view.board.id));
  }

  async deleteGroup(
    userId: string,
    tokenId: string | null,
    input: Scope & { board: string; name: string; moveTo?: string }
  ) {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const view = await this.tickets.findBoardByKey(userId, workspaceId, input.board);
    const group = this.pick(view.groups, input.name, 'group');
    const moveTo = input.moveTo ? this.pick(view.groups, input.moveTo, 'group').id : undefined;
    return this.boardSummary(await this.tickets.removeGroup(userId, group.id, moveTo));
  }

  // ---------- tickets ----------

  /**
   * Reorder a ticket. `status` + `statusPosition` place it in the kanban view;
   * `group` + `groupPosition` place it in the table view. Positions are 0-based
   * indexes in the destination list; omit one to append.
   */
  async moveTicket(
    userId: string,
    tokenId: string | null,
    input: Scope & { key: string; status?: string; statusPosition?: number; group?: string; groupPosition?: number }
  ): Promise<TicketReadResult> {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const detail = await this.tickets.getTicketByKey(userId, workspaceId, input.key);
    const view = await this.tickets.getBoard(userId, detail.board.id);
    const statusId = input.status !== undefined ? this.pick(view.statuses, input.status, 'status').id : undefined;
    const groupId = input.group !== undefined ? this.pick(view.groups, input.group, 'group').id : undefined;
    const inStatuses = statusId !== undefined || input.statusPosition !== undefined;
    const inGroups = groupId !== undefined || input.groupPosition !== undefined;
    if (!inStatuses && !inGroups) {
      throw new HttpError('Pass status/statusPosition or group/groupPosition', 400, 'INVALID_MOVE');
    }
    await this.tickets.moveTicket(userId, detail.ticket.id, {
      ...(inStatuses ? { statusId, statusPosition: input.statusPosition } : {}),
      ...(inGroups ? { groupId, position: input.groupPosition } : {}),
    });
    return this.read(userId, workspaceId, detail.ticket.key);
  }

  async deleteTicket(userId: string, tokenId: string | null, input: Scope & { key: string }) {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const detail = await this.tickets.getTicketByKey(userId, workspaceId, input.key);
    await this.tickets.removeTicket(userId, detail.ticket.id);
    return { deleted: detail.ticket.key };
  }

  // ---------- comments ----------

  async editComment(
    userId: string,
    tokenId: string | null,
    input: Scope & { key: string; commentId: string; body: string }
  ) {
    const { workspaceId, detail } = await this.commentOnTicket(userId, tokenId, input);
    const comment = await this.tickets.patchComment(userId, input.commentId, input.body);
    return {
      key: detail.ticket.key,
      comment: { id: comment.id, body: comment.body, updatedAt: comment.updatedAt },
      url: this.ticketUrl(workspaceId, detail.board.id, detail.ticket.key),
    };
  }

  async deleteComment(userId: string, tokenId: string | null, input: Scope & { key: string; commentId: string }) {
    const { detail } = await this.commentOnTicket(userId, tokenId, input);
    await this.tickets.removeComment(userId, input.commentId);
    return { key: detail.ticket.key, deleted: input.commentId };
  }

  /** The comment must belong to the ticket named by key, so ids can't reach across tickets. */
  private async commentOnTicket(userId: string, tokenId: string | null, input: Scope & { key: string; commentId: string }) {
    const workspaceId = await this.workspace(userId, tokenId, input, true);
    const detail = await this.tickets.getTicketByKey(userId, workspaceId, input.key);
    if (!detail.comments.some((comment) => comment.id === input.commentId)) {
      throw new HttpError(`Comment ${input.commentId} is not on ${detail.ticket.key}`, 404, 'COMMENT_NOT_FOUND');
    }
    return { workspaceId, detail };
  }

  private boardSummary(view: TicketBoardView) {
    return {
      board: {
        key: view.board.key,
        name: view.board.name,
        description: view.board.description,
        ticketCount: view.board.ticketCount,
        openCount: view.board.openCount,
      },
      statuses: [...view.statuses]
        .sort((a, b) => a.position - b.position)
        .map((status) => ({ name: status.name, category: status.category, color: status.color })),
      groups: [...view.groups].sort((a, b) => a.position - b.position).map((group) => ({ name: group.name, color: group.color })),
    };
  }

  private find<T extends { id: string; name: string }>(items: T[], ref: string): T | undefined {
    const wanted = ref.trim().toLowerCase();
    return items.find((item) => item.id === ref.trim()) ?? items.find((item) => item.name.toLowerCase() === wanted);
  }

  /** Ids in current order with `id` moved to `position` (clamped). */
  private placed(items: { id: string; position: number }[], id: string, position: number): string[] {
    const ids = [...items].sort((a, b) => a.position - b.position).map((item) => item.id).filter((item) => item !== id);
    ids.splice(Math.max(0, Math.min(position, ids.length)), 0, id);
    return ids;
  }

  private async read(userId: string, workspaceId: string, key: string): Promise<TicketReadResult> {
    const detail = await this.tickets.getTicketByKey(userId, workspaceId, key);
    const members = await this.tickets.members(userId, workspaceId);
    return {
      ...this.toRow(workspaceId, detail.ticket, [detail.status], [detail.group], members),
      board: { key: detail.board.key, name: detail.board.name },
      description: detail.ticket.description,
      comments: detail.comments.map((comment) => ({
        id: comment.id,
        author: comment.authorName,
        body: comment.body,
        createdAt: comment.createdAt,
        attachments: attachmentsIn(comment.body),
      })),
      descriptionAttachments: attachmentsIn(detail.ticket.description),
      attachments: attachmentsIn(detail.ticket.description, ...detail.comments.map((comment) => comment.body)),
      activity: detail.activity.slice(-MAX_ACTIVITY).map((entry) => ({
        actor: entry.actorName,
        type: entry.type,
        data: this.activityData(entry.type, entry.data, members),
        createdAt: entry.createdAt,
      })),
      createdAt: detail.ticket.createdAt,
      updatedAt: detail.ticket.updatedAt,
    };
  }

  private async workspace(userId: string, tokenId: string | null, scope: Scope, write: boolean): Promise<string> {
    const workspace = await this.docs.resolveWorkspace(userId, tokenId, scope.workspaceRef, {
      defaultWorkspaceId: scope.defaultWorkspaceId,
    });
    if (!workspace) {
      throw new HttpError('workspace or workspaceId is required', 400, 'WORKSPACE_REQUIRED');
    }
    scope.onWorkspace?.(workspace.workspaceId);
    await this.docs.requireWorkspaceAccess(userId, tokenId, workspace.workspaceId, write);
    return workspace.workspaceId;
  }

  /** Match by id or case-insensitive name; a miss lists the valid names. */
  private pick<T extends { id: string; name: string }>(items: T[], ref: string, label: 'status' | 'group'): T {
    const hit = this.find(items, ref);
    if (!hit) {
      throw new HttpError(
        `Unknown ${label} "${ref}". Use one of: ${items.map((item) => item.name).join(', ')}`,
        400,
        label === 'status' ? 'UNKNOWN_STATUS' : 'UNKNOWN_GROUP',
        { candidates: items.map((item) => item.name) }
      );
    }
    return hit;
  }

  private memberIds(members: Member[], refs: string[]): string[] {
    return refs.map((ref) => {
      const wanted = ref.trim().toLowerCase();
      const hit = members.find((member) => member.email.toLowerCase() === wanted || member.userId === ref.trim());
      if (!hit) {
        throw new HttpError(`${ref} is not a member of this workspace`, 400, 'INVALID_ASSIGNEE');
      }
      return hit.userId;
    });
  }

  private memberLabels(members: Member[], ids: string[]): string[] {
    return ids.map((id) => members.find((member) => member.userId === id)?.email ?? id);
  }

  private activityData(type: string, data: Record<string, unknown>, members: Member[]) {
    if (type !== 'assignees') return data;
    const labels = (value: unknown) => this.memberLabels(members, Array.isArray(value) ? (value as string[]) : []);
    return { added: labels(data.added), removed: labels(data.removed) };
  }

  private toRow(
    workspaceId: string,
    ticket: PublicTicket,
    statuses: PublicTicketStatus[],
    groups: PublicTicketGroup[],
    members: Member[]
  ): TicketRow {
    return {
      key: ticket.key,
      title: ticket.title,
      status: statuses.find((status) => status.id === ticket.statusId)?.name ?? '',
      group: groups.find((group) => group.id === ticket.groupId)?.name ?? '',
      priority: ticket.priority,
      assignees: this.memberLabels(members, ticket.assigneeIds),
      dueDate: ticket.dueDate,
      labels: ticket.labels,
      commentCount: ticket.commentCount,
      url: this.ticketUrl(workspaceId, ticket.boardId, ticket.key),
    };
  }
}
