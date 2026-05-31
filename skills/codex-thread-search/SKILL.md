---
name: codex-thread-search
description: Find, inspect, and reference previous local Codex threads. Use when the user asks to search old Codex conversations, list recent threads, inspect another thread, or use another thread as context.
---

# Codex Thread Search

Use the `codex-thread-search` MCP tools to retrieve local Codex thread context.

## Workflow

- Use `search_threads` when the user gives keywords, a project name, or a rough memory of the thread.
- Use `list_threads` when the user asks for recent threads or threads for a workspace.
- Use `read_thread_context` before using another thread as context. Prefer the compact context bundle over full transcripts.
- Use `read_thread_messages` only when the compact context is insufficient or the user asks for the transcript.
- Use `related_threads` when a thread may have spawned subagent work.

## Defaults

- Search excludes archived threads and the current thread unless the user asks otherwise.
- Search covers thread metadata and user/assistant messages, not developer messages or tool output.
- When citing thread information, mention the thread title and id prefix so the user can identify the source.
