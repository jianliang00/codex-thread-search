import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";

const DEFAULT_LIST_LIMIT = 20;
const DEFAULT_SEARCH_LIMIT = 10;
const DEFAULT_CONTEXT_CHARS = 12000;
const DEFAULT_MESSAGES_CHARS = 20000;
const MAX_LIMIT = 100;
const MESSAGE_ROLES = new Set(["user", "assistant"]);

export function defaultCodexPaths(env = process.env) {
  const codexHome = env.CODEX_HOME || path.join(os.homedir(), ".codex");
  return {
    codexHome,
    stateDbPath: path.join(codexHome, "state_5.sqlite"),
    sessionsDir: path.join(codexHome, "sessions"),
    currentThreadId: env.CODEX_THREAD_ID || ""
  };
}

export function extractMessageFromEvent(event) {
  if (event?.type !== "response_item") return null;
  const payload = event.payload;
  if (payload?.type !== "message") return null;
  if (!MESSAGE_ROLES.has(payload.role)) return null;

  const text = extractText(payload.content);
  if (!text || isNoiseMessage(payload.role, text)) return null;

  return {
    timestamp: event.timestamp || null,
    role: payload.role,
    text
  };
}

export async function parseRolloutMessages(rolloutPath) {
  if (!rolloutPath || !fs.existsSync(rolloutPath)) return [];

  const input = fs.createReadStream(rolloutPath, { encoding: "utf8" });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  const messages = [];

  for await (const line of lines) {
    const message = extractMessageFromJsonLine(line);
    if (message) {
      messages.push({ index: messages.length, ...message });
    }
  }

  return messages;
}

export function listThreads(options = {}) {
  const paths = resolvePaths(options);
  return withDb(paths.stateDbPath, (db) => {
    const { where, params } = buildThreadWhere(options, paths);
    const limit = clampLimit(options.limit, DEFAULT_LIST_LIMIT);
    const rows = db
      .prepare(
        `SELECT ${threadColumns()}
         FROM threads
         ${where}
         ORDER BY COALESCE(updated_at_ms, updated_at * 1000) DESC, id DESC
         LIMIT ?`
      )
      .all(...params, limit);
    return rows.map(threadCard);
  });
}

export async function searchThreads(options = {}) {
  const query = String(options.query || "").trim();
  if (!query) throw new Error("query is required");

  const paths = resolvePaths(options);
  const limit = clampLimit(options.limit, DEFAULT_SEARCH_LIMIT);

  const rows = withDb(paths.stateDbPath, (db) => getFilteredThreads(db, options, paths));
  const byId = new Map();
  const addHit = (thread, score, match) => {
    let entry = byId.get(thread.id);
    if (!entry) {
      entry = {
        thread: threadCard(thread),
        score: 0,
        matchedFields: [],
        snippets: []
      };
      byId.set(thread.id, entry);
    }
    entry.score = Math.max(entry.score, score);
    if (match?.field && !entry.matchedFields.includes(match.field)) {
      entry.matchedFields.push(match.field);
    }
    if (match?.snippet && entry.snippets.length < 4) {
      entry.snippets.push(match);
    }
  };

  for (const row of rows) {
    for (const field of ["title", "preview", "first_user_message"]) {
      const value = row[field] || "";
      if (contains(value, query)) {
        addHit(row, metadataScore(field), {
          field,
          snippet: makeSnippet(value, query)
        });
      }
    }
  }

  const pathToThread = new Map(
    rows
      .filter((row) => row.rollout_path)
      .map((row) => [path.resolve(row.rollout_path), row])
  );
  const messageHits = await searchMessageHits(rows, pathToThread, query, paths.sessionsDir, options.rgPath);
  for (const hit of messageHits) {
    addHit(hit.thread, 100, {
      field: `message.${hit.role}`,
      timestamp: hit.timestamp,
      snippet: hit.snippet
    });
  }

  return Array.from(byId.values())
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return Date.parse(b.thread.updatedAt) - Date.parse(a.thread.updatedAt);
    })
    .slice(0, limit)
    .map(({ thread, matchedFields, snippets }) => ({
      ...thread,
      matchedFields,
      snippets
    }));
}

export async function readThreadContext(options = {}) {
  const maxChars = clampPositive(options.maxChars, DEFAULT_CONTEXT_CHARS);
  const paths = resolvePaths(options);
  const query = String(options.query || "").trim();

  const row = withDb(paths.stateDbPath, (db) => resolveThread(db, options.threadId));
  const messages = await parseRolloutMessages(row.rollout_path);
  const firstUserMessage = messages.find((message) => message.role === "user")?.text || "";
  const assistantMessages = messages.filter((message) => message.role === "assistant");
  const lastAssistantMessage = assistantMessages.at(-1)?.text || "";
  const matchedSnippets = query
    ? messages
        .filter((message) => contains(message.text, query))
        .slice(0, 8)
        .map((message) => ({
          index: message.index,
          role: message.role,
          timestamp: message.timestamp,
          snippet: makeSnippet(message.text, query, 240)
        }))
    : [];

  return fitObjectToCharLimit(
    {
      thread: threadCard(row),
      messageCount: messages.length,
      firstUserMessage: truncate(firstUserMessage, 3000),
      preview: truncate(row.preview || "", 2000),
      lastAssistantMessage: truncate(lastAssistantMessage, 5000),
      matchedSnippets
    },
    maxChars
  );
}

export async function readThreadMessages(options = {}) {
  const maxChars = clampPositive(options.maxChars, DEFAULT_MESSAGES_CHARS);
  const start = Math.max(0, Number.parseInt(options.start ?? 0, 10) || 0);
  const limit = clampLimit(options.limit, DEFAULT_LIST_LIMIT);
  const paths = resolvePaths(options);

  const row = withDb(paths.stateDbPath, (db) => resolveThread(db, options.threadId));
  const messages = await parseRolloutMessages(row.rollout_path);
  const selected = messages.slice(start, start + limit).map((message) => ({
    ...message,
    text: truncate(message.text, 6000)
  }));

  return fitObjectToCharLimit(
    {
      thread: threadCard(row),
      start,
      limit,
      returned: selected.length,
      totalMessages: messages.length,
      messages: selected
    },
    maxChars
  );
}

export function relatedThreads(options = {}) {
  const paths = resolvePaths(options);
  return withDb(paths.stateDbPath, (db) => {
    const row = resolveThread(db, options.threadId);
    const parents = db
      .prepare(
        `SELECT e.status, ${prefixedThreadColumns("p")}
         FROM thread_spawn_edges e
         JOIN threads p ON p.id = e.parent_thread_id
         WHERE e.child_thread_id = ?`
      )
      .all(row.id)
      .map((item) => ({ status: item.status, thread: threadCard(unprefixThread(item, "p")) }));
    const children = db
      .prepare(
        `SELECT e.status, ${prefixedThreadColumns("c")}
         FROM thread_spawn_edges e
         JOIN threads c ON c.id = e.child_thread_id
         WHERE e.parent_thread_id = ?
         ORDER BY COALESCE(c.updated_at_ms, c.updated_at * 1000) DESC`
      )
      .all(row.id)
      .map((item) => ({ status: item.status, thread: threadCard(unprefixThread(item, "c")) }));

    return {
      thread: threadCard(row),
      parents,
      children
    };
  });
}

function resolvePaths(options) {
  const defaults = defaultCodexPaths();
  return {
    stateDbPath: options.stateDbPath || defaults.stateDbPath,
    sessionsDir: options.sessionsDir || defaults.sessionsDir,
    currentThreadId:
      options.currentThreadId === undefined ? defaults.currentThreadId : options.currentThreadId
  };
}

function withDb(stateDbPath, callback) {
  if (!fs.existsSync(stateDbPath)) {
    throw new Error(`Codex state database not found: ${stateDbPath}`);
  }
  const db = new DatabaseSync(stateDbPath, { readOnly: true });
  try {
    return callback(db);
  } finally {
    db.close();
  }
}

function getFilteredThreads(db, options, paths) {
  const { where, params } = buildThreadWhere(options, paths);
  return db
    .prepare(
      `SELECT ${threadColumns()}
       FROM threads
       ${where}`
    )
    .all(...params);
}

function buildThreadWhere(options, paths) {
  const clauses = [];
  const params = [];

  if (!options.includeArchived) clauses.push("archived = 0");
  if (!options.includeCurrent && paths.currentThreadId) {
    clauses.push("id != ?");
    params.push(paths.currentThreadId);
  }
  if (options.cwd) {
    clauses.push("cwd = ?");
    params.push(options.cwd);
  }
  if (options.updatedAfter) {
    clauses.push("COALESCE(updated_at_ms, updated_at * 1000) >= ?");
    params.push(parseDateMs(options.updatedAfter, "updatedAfter"));
  }
  if (options.updatedBefore) {
    clauses.push("COALESCE(updated_at_ms, updated_at * 1000) <= ?");
    params.push(parseDateMs(options.updatedBefore, "updatedBefore"));
  }

  return {
    where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "",
    params
  };
}

function resolveThread(db, threadIdOrPrefix) {
  const prefix = String(threadIdOrPrefix || "").trim();
  if (!prefix) throw new Error("threadId is required");

  const rows = db
    .prepare(
      `SELECT ${threadColumns()}
       FROM threads
       WHERE id LIKE ?
       ORDER BY COALESCE(updated_at_ms, updated_at * 1000) DESC`
    )
    .all(`${escapeLike(prefix)}%`);
  if (rows.length === 0) throw new Error(`No thread found for id or prefix: ${prefix}`);
  if (rows.length > 1) {
    const candidates = rows.slice(0, 8).map((row) => `${row.id} ${row.title}`).join("; ");
    throw new Error(`Thread id prefix is ambiguous: ${prefix}. Candidates: ${candidates}`);
  }
  return rows[0];
}

async function searchMessageHits(rows, pathToThread, query, sessionsDir, rgPath = "rg") {
  const rgHits = searchWithRg(pathToThread, query, sessionsDir, rgPath);
  if (rgHits !== null) return rgHits;
  return searchByStreaming(rows, query);
}

function searchWithRg(pathToThread, query, sessionsDir, rgPath) {
  if (!fs.existsSync(sessionsDir)) return [];
  const result = spawnSync(
    rgPath,
    [
      "--json",
      "--fixed-strings",
      "--ignore-case",
      "--max-count",
      "5",
      "--",
      query,
      sessionsDir
    ],
    {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: 10000
    }
  );

  if (result.error?.code === "ENOENT") return null;
  if (result.error && result.error.code !== "ENOBUFS") return null;
  if (![0, 1].includes(result.status) && !result.stdout) return null;

  const hits = [];
  const seen = new Set();
  for (const line of result.stdout.split("\n")) {
    if (!line.trim()) continue;
    let item;
    try {
      item = JSON.parse(line);
    } catch {
      continue;
    }
    if (item.type !== "match") continue;
    const filePath = path.resolve(item.data?.path?.text || "");
    const thread = pathToThread.get(filePath);
    if (!thread) continue;

    const message = extractMessageFromJsonLine(item.data?.lines?.text || "");
    if (!message || !contains(message.text, query)) continue;

    const key = `${thread.id}:${message.timestamp}:${message.role}:${message.text.slice(0, 80)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({
      thread,
      role: message.role,
      timestamp: message.timestamp,
      snippet: makeSnippet(message.text, query)
    });
  }
  return hits;
}

async function searchByStreaming(rows, query) {
  const hits = [];
  for (const row of rows) {
    if (!row.rollout_path || !fs.existsSync(row.rollout_path)) continue;
    const messages = await parseRolloutMessages(row.rollout_path);
    for (const message of messages) {
      if (!contains(message.text, query)) continue;
      hits.push({
        thread: row,
        role: message.role,
        timestamp: message.timestamp,
        snippet: makeSnippet(message.text, query)
      });
    }
  }
  return hits;
}

function extractMessageFromJsonLine(line) {
  if (!line?.trim()) return null;
  try {
    return extractMessageFromEvent(JSON.parse(line));
  } catch {
    return null;
  }
}

function extractText(content) {
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part?.text === "string") return part.text;
      if (typeof part?.content === "string") return part.content;
      return "";
    })
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

function isNoiseMessage(role, text) {
  if (role !== "user") return false;
  const trimmed = text.trim();
  return trimmed.startsWith("<environment_context>") && trimmed.includes("</environment_context>");
}

function threadColumns() {
  return [
    "id",
    "rollout_path",
    "created_at",
    "updated_at",
    "cwd",
    "title",
    "tokens_used",
    "archived",
    "archived_at",
    "model",
    "reasoning_effort",
    "source",
    "thread_source",
    "first_user_message",
    "preview",
    "created_at_ms",
    "updated_at_ms"
  ].join(", ");
}

function prefixedThreadColumns(alias) {
  return threadColumns()
    .split(", ")
    .map((column) => `${alias}.${column} AS ${alias}_${column}`)
    .join(", ");
}

function unprefixThread(row, prefix) {
  const output = {};
  for (const key of Object.keys(row)) {
    if (key.startsWith(`${prefix}_`)) {
      output[key.slice(prefix.length + 1)] = row[key];
    }
  }
  return output;
}

function threadCard(row) {
  return {
    id: row.id,
    title: row.title || "",
    cwd: row.cwd || "",
    createdAt: isoFromRow(row, "created"),
    updatedAt: isoFromRow(row, "updated"),
    archived: Boolean(row.archived),
    tokensUsed: row.tokens_used || 0,
    model: row.model || null,
    source: row.thread_source || row.source || null,
    preview: truncate(row.preview || row.first_user_message || "", 500)
  };
}

function isoFromRow(row, kind) {
  const ms = row[`${kind}_at_ms`] || row[`${kind}_at`] * 1000;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function metadataScore(field) {
  if (field === "title") return 300;
  if (field === "preview" || field === "first_user_message") return 200;
  return 100;
}

function contains(value, query) {
  return String(value || "").toLocaleLowerCase().includes(query.toLocaleLowerCase());
}

function makeSnippet(value, query, radius = 180) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  const lower = text.toLocaleLowerCase();
  const needle = query.toLocaleLowerCase();
  const index = lower.indexOf(needle);
  if (index < 0) return truncate(text, radius * 2);

  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + query.length + radius);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < text.length ? "..." : "";
  return `${prefix}${text.slice(start, end)}${suffix}`;
}

function fitObjectToCharLimit(value, maxChars) {
  const clone = structuredClone(value);
  while (JSON.stringify(clone).length > maxChars && clone.matchedSnippets?.length > 1) {
    clone.matchedSnippets.pop();
  }
  while (JSON.stringify(clone).length > maxChars && clone.messages?.length > 1) {
    clone.messages.pop();
    clone.returned = clone.messages.length;
  }

  const overflow = JSON.stringify(clone).length - maxChars;
  if (overflow > 0) {
    if (clone.lastAssistantMessage) {
      clone.lastAssistantMessage = truncate(clone.lastAssistantMessage, Math.max(500, clone.lastAssistantMessage.length - overflow - 200));
    } else if (clone.firstUserMessage) {
      clone.firstUserMessage = truncate(clone.firstUserMessage, Math.max(500, clone.firstUserMessage.length - overflow - 200));
    } else if (clone.messages?.[0]?.text) {
      clone.messages[0].text = truncate(clone.messages[0].text, Math.max(500, clone.messages[0].text.length - overflow - 200));
    }
  }
  return clone;
}

function truncate(value, maxChars) {
  const text = String(value || "");
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 14)).trimEnd()}... [truncated]`;
}

function clampLimit(value, fallback) {
  const parsed = Number.parseInt(value ?? fallback, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, MAX_LIMIT);
}

function clampPositive(value, fallback) {
  const parsed = Number.parseInt(value ?? fallback, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function parseDateMs(value, name) {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error(`${name} must be an ISO-compatible date string`);
  return parsed;
}

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, "\\$&");
}
