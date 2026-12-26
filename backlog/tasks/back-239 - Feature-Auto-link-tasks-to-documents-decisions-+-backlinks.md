---
id: BACK-239
title: 'Feature: Auto-link tasks to documents/decisions + backlinks'
status: Done
assignee:
  - '@Codex'
created_date: 2025-08-17 16:54
updated_date: '2026-12-26T14:07:00Z'
labels:
  - web
  - enhancement
  - docs
dependencies: []
references:
  - >-
    https://github.com/DaSH233/EasyBacklog/commit/94f70c81fd979129aaaaa0131eedcd67ac3352cd
  - >-
    https://github.com/DaSH233/EasyBacklog/commit/b435235be3bab715f27013429e51d43d1f1d87c5
  - >-
    https://github.com/DaSH233/EasyBacklog/commit/fe7d161c1fb5d9a0e72edc66add40787c0453d5e
modified_files:
  - src/core/decisions.ts
  - src/core/document-backlinks.ts
  - src/markdown/record-links.ts
  - src/server/index.ts
  - src/test/decision-removal.test.ts
  - src/test/record-links.test.tsx
  - src/test/server-documents-endpoint.test.ts
  - src/test/web-record-archive.test.tsx
  - src/utils/task-id.ts
  - src/web/App.tsx
  - src/web/components/DecisionsPage.tsx
  - src/web/components/MermaidMarkdown.tsx
  - src/web/components/ReferencedBy.tsx
  - src/web/contexts/TaskIdIndexContext.tsx
  - src/web/lib/api.ts
  - src/web/locales/zh-CN.json
  - src/web/utils/task-id-links.ts
  - README.md
priority: medium
ordinal: 6000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Add first-class linking between tasks and documents/decisions (from issue #271).

Goal:
- Let users reference documents/decisions directly in task content (e.g., "Documented in doc-12" or "See decision-3").
- In the web UI, references render as clickable links to the target doc/decision.
- On a document/decision page, show a "Referenced by" list of tasks that mention it (computed dynamically; no file mutation).

Scope (MVP):
- Recognize references in task body using simple, unambiguous patterns: `doc-<id>` and `decision-<id>` (optionally prefixed with `#`).
- Don't render links inside code blocks.
- No rich previews; plain links with title when available.
- Backlinks computed client-side (or server-side) by scanning tasks for references; do not write backlinks into files.

Notes:
- Extend later to support linking from docs -> tasks, and to other entities if needed.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Web: task detail/body renders doc-<id> and decision-<id> as links to their pages; not inside code blocks
- [x] #2 Web: document/decision pages show a Referenced by list of tasks that mention the ID
- [x] #3 Support patterns: `doc-<n>`, `decision-<n>`, with or without a leading `#` (e.g., #doc-1)
- [x] #4 Links include the target title when available; otherwise show the ID
- [x] #5 No file mutation for backlinks; computed at render time
- [x] #6 Add short docs: how to reference docs/decisions from tasks (examples)
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Use shared Markdown matching for document/decision links and dynamic backlinks; verify code exclusions, canonical IDs, title fallback, and loaded-task updates.
<!-- SECTION:PLAN:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added automatic numeric doc/decision links with optional hash, canonical leading-zero and case handling, target titles and missing-title fallback. Shared Markdown parsing excludes code, existing links, paths and longer identifiers. Document/decision pages show deduplicated Referenced by tasks computed from loaded task descriptions, plans, notes, summaries and comments without file mutation. Added bilingual README examples and Chinese UI label. Verified 93 scoped tests, Bun typecheck, tsc --noEmit, full Biome and build; Edge desktop/mobile fixture checks confirmed forward navigation and document/decision backlinks.
<!-- SECTION:FINAL_SUMMARY:END -->
