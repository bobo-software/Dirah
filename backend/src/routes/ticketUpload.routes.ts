import { Router } from 'express';

import type { TicketsMcpService } from '../services/TicketsMcpService';
import ResponseUtils from '../utils/ResponseUtils';
import { asyncHandler } from '../utils/asyncHandler';

/**
 * /api/ticket-uploads/:token: single-use links made by the MCP
 * create_ticket_image_upload tool. The signed token is the credential; the raw
 * request body is the image, and the upload attaches it to the ticket.
 */
export function createTicketUploadRouter(tickets: TicketsMcpService): Router {
  const router = Router();
  const handler = asyncHandler(async (req, res) => {
    if ((req as typeof req & { _body?: boolean })._body) {
      return ResponseUtils.error(res, 'Send the raw image bytes as the body (curl -T file <url>)', null, 400);
    }
    const result = await tickets.completeImageUpload(req.params.token ?? '', req);
    res.setHeader('Access-Control-Allow-Origin', '*');
    return ResponseUtils.success(res, 'Image stored', result, 201);
  });
  router.put('/:token', handler);
  router.post('/:token', handler);
  return router;
}
