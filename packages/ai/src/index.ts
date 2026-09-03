/**
 * `@sprintwire/ai` — the AI layer.
 *
 * Everything the assistant, the scheduled agents and Claude over MCP can do is
 * derived from the tRPC router here. See `registry.ts` and docs/PROJECT.md §7.
 */

export {
  type AiTool,
  type JsonSchema,
  ToolRegistryError,
  buildToolRegistry,
  findTool,
  toolsFor,
} from './registry.js';
