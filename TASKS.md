# Implementation Slices

Complete one vertical slice at a time. Do not start a later slice while an earlier slice is partially implemented.

- [x] **S1 — Transcript parser:** parse the minimal synthetic user/assistant session and produce an ordered normalized view. Covers A2.
- [x] **S2 — Tool records:** preserve tool-use and tool-result blocks with a render hint that defaults to collapsed. Covers A2–A3.
- [x] **S3 — Recovery:** preserve unknown records and report malformed lines without losing adjacent valid entries. Covers A4.
- [x] **S4 — Discovery:** resolve `CLAUDE_CONFIG_DIR`, scan retained project transcripts, and return safe opaque IDs plus lightweight metadata. Covers A1 and A9.
- [x] **S5 — Read-only API:** serve session lists and selected session data over a token-protected loopback API. Covers A7–A8.
- [x] **S6 — Browser shell:** add project/session navigation and readable user/assistant rendering with safe DOM construction. Covers A2 and A8.
- [x] **S7 — Tool UI:** add accessible collapsed tool-call/result panels and raw fallback panels. Covers A3–A4.
- [x] **S8 — Exact search:** stream exact-text search with bounded snippets and no persistent index. Covers A5 and A9.
- [x] **S9 — Active refresh:** update an open session as its source file grows and stop all watchers on exit. Covers A6.
- [x] **S10 — Plugin launch:** add the namespaced `/history` entry and on-demand helper lifecycle without a permanent daemon. Covers the primary user flow.
- [x] **S11 — Security pass:** verify CSP, output escaping, loopback binding, token enforcement, path isolation, and absence of remote assets. Covers A7–A8.
- [x] **S12 — Retention UX:** explain source-controlled retention and remove sessions from the UI when their source disappears. Covers A10.
