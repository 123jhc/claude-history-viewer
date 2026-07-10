# Decision Log

## D1 — Read-only, zero-copy source access

**Status:** accepted

Read Claude Code transcript files directly. Do not maintain a second conversation store. This minimizes privacy risk and keeps one source of truth. The consequence is that the viewer cannot preserve records deleted by Claude Code.

## D2 — Local browser UI

**Status:** accepted

Use the system browser as a rendering surface, backed by an on-demand loopback helper. Do not use Electron. This gives readable Markdown and long-session navigation without returning the user to a terminal-only interface.

## D3 — No model-generated metadata

**Status:** accepted

Use raw source metadata and the first user prompt for display. Do not generate titles, summaries, tags, classifications, or documents.

## D4 — Preserve complete source history

**Status:** accepted

Keep tool calls, tool results, system events, and unknown records. Tool activity is collapsed by default for readability, not removed.

## D5 — Dependency-free first implementation

**Status:** provisional

Prefer Node built-ins and static assets until an executable contract demonstrates that a dependency materially reduces complexity or security risk.

## D6 — Bounded literal search

**Status:** accepted

Search performs a case-insensitive literal substring match over decoded string values in each source JSONL record. It scans incrementally without regexes or a persistent index, returns at most 100 matches, limits snippets to 240 characters, and accepts queries up to 200 characters. A caller may request case-sensitive matching explicitly.

## D7 — Fragment token and polling lifecycle

**Status:** accepted

The launcher places the per-launch token in the URL fragment so it is never sent in an HTTP request, referrer, or server log. The browser removes the fragment immediately and uses the token only in memory as a Bearer credential. The browser sends a read-only heartbeat while open; the helper exits after 45 seconds without an authenticated request. Active transcripts use byte-offset polling only while visible, avoiding filesystem watcher lifecycle risk.

## D8 — Lazy persisted tool output

**Status:** accepted

Claude Code records oversized tool output either with `persistedOutputPath`/`persistedOutputSize` in `toolUseResult` or with a `<persisted-output>` marker in the tool-result content. Session responses replace that output with an opaque block ID. The source file is opened only after the user expands the matching panel, and only after canonical-path validation keeps it under the selected transcript's `<project>/<sessionId>/tool-results` directory. Inline results over 32 KiB are likewise withheld from the browser response and re-read from their source line on expansion.
