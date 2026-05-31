# Codex Thread Search

Codex Thread Search is a local Codex plugin that lets Codex list, search, and reference previous local Codex threads from the current chat.

It reads Codex's local state database and rollout JSONL files in read-only mode. By default it searches thread titles, previews, first user messages, and user/assistant conversation text while ignoring developer/system messages and tool output.

## Features

- List recent local Codex threads.
- Search old threads by title, preview, first user message, or user/assistant text.
- Read a compact reference bundle for another thread.
- Page through filtered user/assistant messages when more detail is needed.
- Inspect parent/child subagent thread relationships.
- Exclude archived threads and the current thread by default.

## Requirements

- macOS or Linux with local Codex state under `~/.codex`.
- Node.js 22 or newer.
- `rg` from ripgrep for fast body search. If `rg` is not available, the plugin falls back to stream scanning rollout files.

## Installation

Clone the repository and install dependencies:

```bash
git clone https://github.com/jianliang00/codex-thread-search.git
cd codex-thread-search
npm install
```

For local Codex plugin development, place or symlink the project at `~/plugins/codex-thread-search` and register it in your personal Codex marketplace:

```json
{
  "name": "codex-thread-search",
  "source": {
    "source": "local",
    "path": "./plugins/codex-thread-search"
  },
  "policy": {
    "installation": "AVAILABLE",
    "authentication": "ON_INSTALL"
  },
  "category": "Productivity"
}
```

The plugin manifest is `.codex-plugin/plugin.json`, and the MCP server is configured in `.mcp.json`.

## MCP Tools

- `list_threads`: list recent local Codex threads.
- `search_threads`: search thread metadata and user/assistant messages.
- `read_thread_context`: return a compact context bundle for a selected thread.
- `read_thread_messages`: read filtered user/assistant messages from a selected thread.
- `related_threads`: return parent and child subagent thread links.

## Development

Run tests:

```bash
npm test
```

Run a smoke test against your local Codex state:

```bash
npm run smoke
```

Start the MCP server directly:

```bash
node --no-warnings ./src/server.mjs
```

## Privacy

This plugin is intended for local use. It reads local Codex state from `~/.codex/state_5.sqlite` and local rollout logs under `~/.codex/sessions`. It does not modify Codex state.

Be careful before publishing logs, screenshots, or tool output from your local Codex threads, because they may contain private project information.
