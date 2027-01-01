export type McpClosedReason = 'locked' | 'reconnect' | 'gone' | 'error';

export class McpClosed extends Error {
  constructor(readonly reason: McpClosedReason) {
    super(`mcp connection ${reason}`);
    this.name = 'McpClosed';
  }
}
