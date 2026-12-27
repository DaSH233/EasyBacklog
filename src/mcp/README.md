# EasyBacklog MCP adapter

This directory provides the optional local stdio MCP interface. The CLI and its
workflow instructions remain the canonical product surface.

## Directory responsibilities

- [server.ts](server.ts) creates a server backed by `Core` and registers tools,
  resources and prompts.
- [tools/tasks/](tools/tasks/) exposes task operations, including dependencies,
  plan, notes and acceptance criteria through shared task helpers.
- [tools/documents/](tools/documents/) exposes document lifecycle and search operations.
- [tools/milestones/](tools/milestones/) adapts shared
  [milestone operations](../core/milestone-operations.ts) to MCP responses. CLI and
  HTTP call the same core operations directly; alias and grouping rules live in
  [core/milestones.ts](../core/milestones.ts).
- [tools/definition-of-done/](tools/definition-of-done/) manages project checklist defaults.
- [tools/workflow/](tools/workflow/) and [resources/](resources/) expose workflow guidance.
- [../guidelines/mcp/](../guidelines/mcp/) contains the bundled MCP workflow text.

Use `addDependencies`, `removeDependencies`, `addModifiedFiles` and `removeModifiedFiles` for incremental task edits. Omit untouched fields. An empty replacement array clears the list. Do not combine a replacement with additions or removals to the same list. Use `clearContent: true` in `document_update` to erase the body and omit `content`.

Each acceptance criterion and Definition of Done item must fit on one logical line. When completing work, submit checklist changes and the terminal status together. Only set `force: true` with explicit user approval to leave items unchecked. Assign milestones using existing IDs or unique titles. The `ready` filter selects unique tasks in the first configured status with satisfied dependencies, independently of open questions.

Omit `content` in `document_create` to start from the selected type's Markdown template. The default type is `other`. Pass `content: ""` for a blank body. Omitting `content` in `document_update` preserves the existing body.

Use `task_ask` with `id`, `body` and optional `author`. Find tasks awaiting feedback with `task_list` and `needsFeedback: true`. Read the number with `task_view`, then supply `number`, `id` and `body` to `task_answer`. Answers are stored once per question.

- Search `decision_list` by `status` and `search`. Use `decision_view` and `decision_history` with a document `id` to read a decision, trace replacements and check related tasks.
- To preview a demotion, call `task_edit` with `id`, `status: "Draft"` and `preview: true`. For deletion, call `task_delete` with an archived ID and `preview: true`. Check `affected` and repeat without `preview`, passing `revision` as `expectedImpact`. A conflict requires a fresh preview. Use the new ID after conversion.
- `task_view` includes recorded status and checklist changes. Checklist numbers describe the list at the time of the change. Earlier history may be unknown. Lists and search omit the history and require every supplied label.
- Use `decision_create` with `title` and optional `content` to propose a choice. `task_promote_answer` takes the task `id`, question `number` and optional `title` and `decision` overrides. It preserves the answer and returns the same decision on repeat calls. Use the decision's document ID in task `documentation`, for example `doc-1`. Older document IDs in `references` remain readable.
- Use `decision_accept`, `decision_reject` or `decision_supersede` with a document `id` only for a confirmed choice. For `decision_supersede` pass the replacement ID in `by`. The replacement's status stays unchanged.

For shared architectural choices use `document_create` with `type: "decision"`. Use `document_update` with the document ID and `decisionStatus` to set `proposed` (default), `accepted`, `rejected`, or `superseded` without changing the body. Use `supersededBy` with a replacement decision document ID to link the older decision. An empty string removes the link. See [Migrating legacy decision records](../../CLI-INSTRUCTIONS.md#migrating-legacy-decision-records) for records from the retired standalone module.

Document tool `path` inputs are subdirectories under the configured docs directory, for example `guides/setup`.
Created and updated document responses include the persisted docs-relative file path. Absolute paths and traversal
segments such as `..` are rejected by the shared core/filesystem path handling.

`document_archive` calls `Core.archiveDocument`, the function behind `backlog doc archive`. The document's file moves
unchanged to the same relative path under `backlog/archive/docs/`, its ID stays reserved, and the document stays
viewable and becomes read-only. No task is changed: the result names the tasks and drafts whose documentation list names
the moved file.

`document_restore` and `document_delete` call `Core.restoreDocument` and `Core.deleteDocument`, the functions behind
`backlog doc restore` and `backlog doc delete`. Restore moves an archived document's file back, unchanged, to the same
relative path under `backlog/docs/`. Delete works only on an archived document, asks no question, removes its file and
releases its ID when no other file, branch or document attachment reserves the number. The result names tasks and drafts that still link to the ID or file.

## Development workflow

```bash
# Run the stdio server from the repo
bun run cli mcp start

# Or via the globally installed CLI
backlog mcp start

# Tests
bun test --timeout=10000 src/test/mcp-
```

The MCP tests cover tool schemas, mutations, validation failures, workflow resources
and server lifecycle behavior.
