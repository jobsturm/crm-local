/**
 * Local MCP Server DTOs - Shared between Frontend and Backend
 */

export interface McpStatusDto {
  /** Whether MCP is enabled in settings */
  enabled: boolean;
  /** Whether the local MCP HTTP listener is currently running */
  running: boolean;
  /** Configured port (default 3457) */
  port: number;
  /** Full local endpoint URL when running (e.g. http://127.0.0.1:3457/mcp) */
  url: string;
  /** Bearer token required in Authorization header */
  token: string;
  /** List of registered MCP tool names */
  tools: string[];
  /** Last startup error if the listener failed to bind */
  error?: string;
}
