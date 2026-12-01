import { Router } from 'express';
import { healthRouter } from './health.routes';
import { createAuthRouter } from './auth.routes';
import { createWorkspaceRouter } from './workspace.routes';
import { createPageRouter } from './page.routes';
import { createBlobRouter } from './blob.routes';
import { createPublicRouter } from './public.routes';
import { createInviteRouter } from './invite.routes';
import { createMemberRouter } from './member.routes';
import { createAiRouter } from './ai.routes';
import { createAdminRouter } from './admin.routes';
import { createKanbanCardRouter, createKanbanColumnRouter, createNoteRouter, createNoteTagRouter } from './note.routes';
import type { AuthService } from '../services/AuthService';
import type { PageService } from '../services/PageService';
import type { BlobService } from '../services/BlobService';
import type { MemberService } from '../services/MemberService';
import type { ShareService } from '../services/ShareService';
import type { AiService } from '../services/AiService';
import type { CryptoService } from '../services/CryptoService';
import type { OAuthService } from '../services/OAuthService';
import type { McpTokenService } from '../services/McpTokenService';
import type { McpOAuthService } from '../services/McpOAuthService';
import type { SystemAdminAuthService } from '../services/SystemAdminAuthService';
import type { AdminService } from '../services/AdminService';
import type { NoteService } from '../services/NoteService';
import { createTaskItemRouter, createTaskListRouter } from './task.routes';
import type { TaskListService } from '../services/TaskListService';
import {
  createTicketBoardRouter,
  createTicketCommentRouter,
  createTicketGroupRouter,
  createTicketRouter,
  createTicketStatusRouter,
} from './ticket.routes';
import type { TicketService } from '../services/TicketService';
import { createMcpSettingsRouter } from './mcpSettings.routes';
import { createMcpOAuthApproveRouter } from './mcpOAuth.routes';
import { createAssetRouter, createMediaRouter, createUploadRouter, createWorkspaceAssetRouter } from './asset.routes';
import type { AssetService } from '../services/AssetService';
import type { MediaUrlService } from '../services/MediaUrlService';
import type { AssetsMcpService } from '../services/AssetsMcpService';
import type { TicketsMcpService } from '../services/TicketsMcpService';
import { createTicketUploadRouter } from './ticketUpload.routes';

export function createApiRouter(
  authService: AuthService,
  pageService: PageService,
  blobService: BlobService,
  memberService: MemberService,
  shareService: ShareService,
  aiService: AiService,
  cryptoService: CryptoService,
  oauthService: OAuthService,
  mcpTokenService: McpTokenService,
  mcpOAuthService: McpOAuthService,
  systemAdminAuthService: SystemAdminAuthService,
  adminService: AdminService,
  noteService: NoteService,
  taskListService: TaskListService,
  ticketService: TicketService,
  media?: { assets: AssetService; urls: MediaUrlService; mcp?: AssetsMcpService; tickets?: TicketsMcpService }
): Router {
  const router = Router();
  router.use('/health', healthRouter);
  router.use('/auth', createAuthRouter(authService, cryptoService, oauthService));
  if (media) {
    router.use('/workspaces/:id/assets', createWorkspaceAssetRouter(media.assets, blobService, media.urls));
    router.use('/assets', createAssetRouter(media.assets, blobService, media.urls));
    router.use('/media', createMediaRouter(media.assets, blobService, media.urls));
    if (media.mcp) router.use('/uploads', createUploadRouter(media.mcp));
    if (media.tickets) router.use('/ticket-uploads', createTicketUploadRouter(media.tickets));
  }
  router.use('/workspaces', createWorkspaceRouter(authService, pageService, blobService, memberService, cryptoService, noteService, taskListService, ticketService, mcpTokenService));
  router.use('/pages', createPageRouter(pageService, shareService));
  router.use('/notes', createNoteRouter(noteService, blobService));
  router.use('/kanban-columns', createKanbanColumnRouter(noteService));
  router.use('/kanban-cards', createKanbanCardRouter(noteService));
  router.use('/note-tags', createNoteTagRouter(noteService));
  router.use('/task-lists', createTaskListRouter(taskListService));
  router.use('/task-list-items', createTaskItemRouter(taskListService));
  router.use('/ticket-boards', createTicketBoardRouter(ticketService));
  router.use('/ticket-statuses', createTicketStatusRouter(ticketService));
  router.use('/ticket-groups', createTicketGroupRouter(ticketService));
  router.use('/tickets', createTicketRouter(ticketService));
  router.use('/ticket-comments', createTicketCommentRouter(ticketService));
  router.use('/blobs', createBlobRouter(blobService));
  router.use('/public', createPublicRouter(shareService, blobService));
  router.use('/invites', createInviteRouter(memberService));
  router.use('/members', createMemberRouter(memberService));
  router.use('/ai', createAiRouter(aiService));
  router.use('/mcp', createMcpSettingsRouter(mcpTokenService));
  router.use('/mcp', createMcpOAuthApproveRouter(mcpOAuthService));
  router.use('/admin', createAdminRouter(systemAdminAuthService, adminService));
  return router;
}
