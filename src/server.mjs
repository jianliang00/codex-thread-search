import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { asMcpError, asMcpResult, createToolHandlers } from "./tools.mjs";

const server = new McpServer({
  name: "codex-thread-search",
  version: "0.1.0"
});

const handlers = createToolHandlers();

function register(name, config, handler) {
  server.registerTool(name, config, async (args) => {
    try {
      return asMcpResult(await handler(args));
    } catch (error) {
      return asMcpError(error);
    }
  });
}

register(
  "list_threads",
  {
    title: "List Codex Threads",
    description: "List recent local Codex threads from the read-only Codex state database.",
    inputSchema: {
      limit: z.number().int().min(1).max(100).optional(),
      includeArchived: z.boolean().optional(),
      includeCurrent: z.boolean().optional(),
      cwd: z.string().optional(),
      updatedAfter: z.string().optional(),
      updatedBefore: z.string().optional()
    }
  },
  handlers.list_threads
);

register(
  "search_threads",
  {
    title: "Search Codex Threads",
    description: "Search thread titles, previews, first user messages, and user/assistant conversation text.",
    inputSchema: {
      query: z.string().min(1),
      limit: z.number().int().min(1).max(100).optional(),
      includeArchived: z.boolean().optional(),
      includeCurrent: z.boolean().optional(),
      cwd: z.string().optional()
    }
  },
  handlers.search_threads
);

register(
  "read_thread_context",
  {
    title: "Read Codex Thread Context",
    description: "Return a compact reference bundle for a selected Codex thread.",
    inputSchema: {
      threadId: z.string().min(1),
      query: z.string().optional(),
      maxChars: z.number().int().min(1000).max(100000).optional()
    }
  },
  handlers.read_thread_context
);

register(
  "read_thread_messages",
  {
    title: "Read Codex Thread Messages",
    description: "Read filtered user and assistant messages from a selected Codex thread.",
    inputSchema: {
      threadId: z.string().min(1),
      start: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      maxChars: z.number().int().min(1000).max(100000).optional()
    }
  },
  handlers.read_thread_messages
);

register(
  "related_threads",
  {
    title: "Related Codex Threads",
    description: "Return parent and child subagent thread links for a Codex thread.",
    inputSchema: {
      threadId: z.string().min(1)
    }
  },
  handlers.related_threads
);

await server.connect(new StdioServerTransport());
