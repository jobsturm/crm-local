/**
 * Local MCP Server Management Routes
 *
 * GET  /api/mcp/status           - Get live MCP server status, URL, token, and tools
 * POST /api/mcp/regenerate-token - Rotate the local MCP Bearer token
 */

import { Router, type Request, type Response, type NextFunction } from 'express';
import type { McpStatusDto } from '@crm-local/shared';
import type { McpService } from '../services/mcp.service.js';

export function createMcpRoutes(mcpService: McpService): Router {
  const router = Router();

  router.get('/status', async (_req: Request, res: Response<McpStatusDto>, next: NextFunction) => {
    try {
      await mcpService.ensureToken();
      res.json(mcpService.getStatus());
    } catch (error) {
      next(error);
    }
  });

  router.post(
    '/regenerate-token',
    async (_req: Request, res: Response<McpStatusDto>, next: NextFunction) => {
      try {
        await mcpService.regenerateToken();
        res.json(mcpService.getStatus());
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}
