# Product Definition

## Problem

Claude Code CLI sessions are saved locally, but reviewing long historical conversations in a terminal is uncomfortable. Users need a clearer way to find and read past sessions without changing how they use Claude Code.

## Product statement

Claude History Viewer is a local, read-only browser for Claude Code CLI transcript files.

## Primary user flow

1. The user opens the viewer from Claude Code or a local launcher.
2. The viewer discovers every transcript still present in the configured Claude data directory.
3. The user browses projects and sessions or searches for exact text.
4. The selected session renders user messages and assistant messages in order.
5. Tool calls and results remain available but are collapsed by default.
6. If the selected transcript is still growing, the view refreshes while the viewer remains open.

## In scope

- Existing and currently active Claude Code CLI sessions.
- Project and session navigation.
- First raw user prompt as the unnamed session label, truncated only for display.
- Exact-text search over source transcripts.
- Markdown, code, tables, diffs, tool calls, tool results, and system/unknown records.
- Local browser UI.
- Clear diagnostics for unreadable, malformed, or unsupported records.

## Out of scope

- Generated titles, summaries, tags, categories, or documents.
- Semantic or vector search.
- Conversation editing or deletion.
- Transcript archive, backup, synchronization, or recovery.
- Cloud hosting, accounts, sharing, analytics, or telemetry.
- Codex, Gemini CLI, or other coding-agent formats in the first version.
- Resuming or controlling Claude sessions from the viewer.

## Retention behavior

The viewer displays only transcript files that Claude Code still retains. It does not prevent cleanup and cannot recover a transcript after Claude Code or the user deletes it.

## Product promise

What is shown is a faithful view of existing source records, not an AI-generated interpretation.
