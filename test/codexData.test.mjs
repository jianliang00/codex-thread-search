import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  extractMessageFromEvent,
  parseRolloutMessages,
  readThreadContext,
  readThreadMessages,
  relatedThreads,
  searchThreads
} from "../src/codexData.mjs";
import { createToolHandlers } from "../src/tools.mjs";

test("extractMessageFromEvent keeps user/assistant text and drops noise", () => {
  assert.equal(
    extractMessageFromEvent({
      type: "response_item",
      payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "secret" }] }
    }),
    null
  );
  assert.equal(
    extractMessageFromEvent({
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "<environment_context>\n  <cwd>/tmp</cwd>\n</environment_context>" }]
      }
    }),
    null
  );
  assert.deepEqual(
    extractMessageFromEvent({
      timestamp: "2026-05-31T00:00:00.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "Use WeatherKit." }]
      }
    }),
    {
      timestamp: "2026-05-31T00:00:00.000Z",
      role: "assistant",
      text: "Use WeatherKit."
    }
  );
});

test("parseRolloutMessages ignores tool calls and tool outputs", async () => {
  const fixture = await createFixture();
  const messages = await parseRolloutMessages(fixture.rollouts.weather);
  assert.deepEqual(
    messages.map((message) => [message.role, message.text]),
    [
      ["user", "请实现天气 App"],
      ["assistant", "可以使用 WeatherKit。"]
    ]
  );
});

test("searchThreads ranks metadata above message hits and filters current/archived", async () => {
  const fixture = await createFixture();
  const results = await searchThreads({
    query: "天气",
    stateDbPath: fixture.stateDbPath,
    sessionsDir: fixture.sessionsDir,
    currentThreadId: "thread-current",
    rgPath: "rg"
  });

  assert.equal(results[0].id, "thread-weather");
  assert.equal(results.some((thread) => thread.id === "thread-current"), false);
  assert.equal(results.some((thread) => thread.id === "thread-archived"), false);
  assert.deepEqual(results[0].matchedFields.includes("title"), true);
});

test("searchThreads can include archived and current threads", async () => {
  const fixture = await createFixture();
  const results = await searchThreads({
    query: "天气",
    stateDbPath: fixture.stateDbPath,
    sessionsDir: fixture.sessionsDir,
    currentThreadId: "thread-current",
    includeArchived: true,
    includeCurrent: true
  });
  const ids = results.map((thread) => thread.id);
  assert.equal(ids.includes("thread-current"), true);
  assert.equal(ids.includes("thread-archived"), true);
});

test("readThreadContext resolves unique prefixes and returns matched snippets", async () => {
  const fixture = await createFixture();
  const context = await readThreadContext({
    threadId: "thread-wea",
    query: "WeatherKit",
    stateDbPath: fixture.stateDbPath,
    sessionsDir: fixture.sessionsDir,
    maxChars: 4000
  });
  assert.equal(context.thread.id, "thread-weather");
  assert.match(context.firstUserMessage, /天气/);
  assert.match(context.lastAssistantMessage, /WeatherKit/);
  assert.equal(context.matchedSnippets.length, 1);
});

test("readThreadMessages paginates filtered messages", async () => {
  const fixture = await createFixture();
  const result = await readThreadMessages({
    threadId: "thread-weather",
    start: 1,
    limit: 1,
    stateDbPath: fixture.stateDbPath,
    sessionsDir: fixture.sessionsDir
  });
  assert.equal(result.returned, 1);
  assert.equal(result.messages[0].role, "assistant");
});

test("relatedThreads returns parent and child thread cards", async () => {
  const fixture = await createFixture();
  const related = relatedThreads({
    threadId: "thread-weather",
    stateDbPath: fixture.stateDbPath,
    sessionsDir: fixture.sessionsDir
  });
  assert.equal(related.parents[0].thread.id, "thread-parent");
  assert.equal(related.children[0].thread.id, "thread-child");
});

test("tool handlers exercise MCP tool behavior without real Codex state", async () => {
  const fixture = await createFixture();
  const tools = createToolHandlers({
    stateDbPath: fixture.stateDbPath,
    sessionsDir: fixture.sessionsDir,
    currentThreadId: "thread-current"
  });

  assert.equal((await tools.list_threads({ limit: 2 })).length, 2);
  assert.equal((await tools.search_threads({ query: "远程桌面" }))[0].id, "thread-remote");
  assert.equal((await tools.read_thread_context({ threadId: "thread-remote" })).thread.id, "thread-remote");
  assert.equal((await tools.read_thread_messages({ threadId: "thread-remote" })).messages.length, 2);
  assert.equal((await tools.related_threads({ threadId: "thread-weather" })).children.length, 1);
});

test("ambiguous id prefixes fail clearly", async () => {
  const fixture = await createFixture();
  await assert.rejects(
    () =>
      readThreadContext({
        threadId: "thread",
        stateDbPath: fixture.stateDbPath,
        sessionsDir: fixture.sessionsDir
      }),
    /ambiguous/
  );
});

async function createFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-thread-search-"));
  const sessionsDir = path.join(root, "sessions");
  fs.mkdirSync(sessionsDir, { recursive: true });
  const stateDbPath = path.join(root, "state_5.sqlite");
  const rollouts = {
    weather: path.join(sessionsDir, "weather.jsonl"),
    remote: path.join(sessionsDir, "remote.jsonl"),
    current: path.join(sessionsDir, "current.jsonl"),
    archived: path.join(sessionsDir, "archived.jsonl"),
    parent: path.join(sessionsDir, "parent.jsonl"),
    child: path.join(sessionsDir, "child.jsonl")
  };

  writeJsonl(rollouts.weather, [
    message("developer", "Developer 天气 should not be returned."),
    message("user", "<environment_context>\n  <cwd>/tmp</cwd>\n</environment_context>"),
    message("user", "请实现天气 App"),
    { type: "response_item", payload: { type: "function_call_output", output: "tool output 天气" } },
    message("assistant", "可以使用 WeatherKit。")
  ]);
  writeJsonl(rollouts.remote, [message("user", "远程桌面连不上"), message("assistant", "检查 RDP 3389 端口。")]);
  writeJsonl(rollouts.current, [message("user", "当前线程也提到天气")]);
  writeJsonl(rollouts.archived, [message("user", "归档天气线程")]);
  writeJsonl(rollouts.parent, [message("user", "parent")]);
  writeJsonl(rollouts.child, [message("user", "child")]);

  const db = new DatabaseSync(stateDbPath);
  db.exec(`
    CREATE TABLE threads (
      id TEXT PRIMARY KEY,
      rollout_path TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      source TEXT NOT NULL DEFAULT 'vscode',
      cwd TEXT NOT NULL,
      title TEXT NOT NULL,
      tokens_used INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      archived_at INTEGER,
      model TEXT,
      reasoning_effort TEXT,
      thread_source TEXT,
      first_user_message TEXT NOT NULL DEFAULT '',
      preview TEXT NOT NULL DEFAULT '',
      created_at_ms INTEGER,
      updated_at_ms INTEGER
    );
    CREATE TABLE thread_spawn_edges (
      parent_thread_id TEXT NOT NULL,
      child_thread_id TEXT NOT NULL PRIMARY KEY,
      status TEXT NOT NULL
    );
  `);
  const insert = db.prepare(`
    INSERT INTO threads (
      id, rollout_path, created_at, updated_at, cwd, title, archived,
      first_user_message, preview, created_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insert.run("thread-weather", rollouts.weather, 100, 200, "/tmp/weather", "天气 App 计划", 0, "请实现天气 App", "WeatherKit preview", 100000, 200000);
  insert.run("thread-remote", rollouts.remote, 100, 190, "/tmp/remote", "网络排查", 0, "远程桌面连不上", "RDP preview", 100000, 190000);
  insert.run("thread-current", rollouts.current, 100, 210, "/tmp/weather", "当前天气线程", 0, "当前线程也提到天气", "current", 100000, 210000);
  insert.run("thread-archived", rollouts.archived, 100, 180, "/tmp/weather", "归档天气", 1, "归档天气线程", "archived", 100000, 180000);
  insert.run("thread-parent", rollouts.parent, 100, 170, "/tmp/weather", "Parent", 0, "parent", "parent", 100000, 170000);
  insert.run("thread-child", rollouts.child, 100, 160, "/tmp/weather", "Child", 0, "child", "child", 100000, 160000);
  db.prepare("INSERT INTO thread_spawn_edges (parent_thread_id, child_thread_id, status) VALUES (?, ?, ?)").run("thread-parent", "thread-weather", "closed");
  db.prepare("INSERT INTO thread_spawn_edges (parent_thread_id, child_thread_id, status) VALUES (?, ?, ?)").run("thread-weather", "thread-child", "open");
  db.close();

  return { root, sessionsDir, stateDbPath, rollouts };
}

function writeJsonl(file, events) {
  fs.writeFileSync(file, `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
}

function message(role, text) {
  return {
    timestamp: "2026-05-31T00:00:00.000Z",
    type: "response_item",
    payload: {
      type: "message",
      role,
      content: [
        {
          type: role === "assistant" ? "output_text" : "input_text",
          text
        }
      ]
    }
  };
}
