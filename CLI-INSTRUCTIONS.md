# CLI Reference

Full command reference for EasyBacklog. For getting started, see [README.md](README.md).

Build this repository and add its `dist` directory to your PATH to run the `backlog` command. See [README.md](README.md) for setup.

## Project Setup

| Action      | Example                                              |
|-------------|------------------------------------------------------|
| Initialize project | `backlog init [project-name]` (creates backlog structure with a minimal interactive flow) |
| Re-initialize | `backlog init` (preserves existing config, allows updates) |
| Advanced settings wizard | `backlog config` (no args) — launches the full interactive configuration flow |

`backlog init` keeps first-run setup focused on the essentials:
- **Project name** – identifier for your backlog (defaults to the current directory on re-run).
- **Backlog folder** – choose `backlog/`, `.backlog/`, or a custom project-relative path.
- **Config location** – for built-in folders, choose folder-local `config.yml` or root `backlog.config.yml`; custom paths use root `backlog.config.yml`.
- **Integration choice** – decide whether your AI tools use **CLI instructions** (recommended), the optional **MCP connector**, or no AI setup.
- **Instruction files (CLI path)** – the CLI setup writes a short nudge to AGENTS.md by default in non-interactive setup. `--agent-instructions cursor` also selects AGENTS.md, and the interactive CLI and Web setup identify Cursor under that shared target. Existing user-managed `.cursor/rules` files may coexist; EasyBacklog does not migrate or remove them, and repeated initialization preserves non-Backlog content in AGENTS.md.
- **Advanced settings prompt** – default answer "No" finishes init immediately; choosing "Yes" jumps straight into the advanced wizard documented in [ADVANCED-CONFIG.md](ADVANCED-CONFIG.md).

The advanced wizard includes interactive Definition of Done defaults editing (add/remove/reorder/clear), so project checklist defaults can be managed without manual YAML edits.

You can rerun the wizard anytime with `backlog config`. All existing CLI flags (for example `--defaults`, `--agent-instructions`) continue to provide fully non-interactive setups, and init also supports `--backlog-dir <path>` plus `--config-location <folder|root>` for scripted configuration.

Humans and agents can run `backlog instructions` for workflow guides and `backlog instructions overview` for the overview.

## Task Management

| Action      | Example                                              |
|-------------|------------------------------------------------------|
| Create task | `backlog task create "Add OAuth System"`                    |
| Create with description | `backlog task create "Feature" -d "Add authentication system"` |
| Create with assignee | `backlog task create "Feature" -a @sara`           |
| Create with status | `backlog task create "Feature" -s "In Progress"`    |
| Create with labels | `backlog task create "Feature" -l auth,backend`     |
| Create with priority | `backlog task create "Feature" --priority high`     |
| Create with due date | `backlog task create "Feature" --due-date 2026-08-10` |
| Create with plan | `backlog task create "Feature" --plan "1. Research\n2. Implement"`     |
| Create with AC | `backlog task create "Feature" --ac "Must work,Must be tested"` |
| Add DoD items on create | `backlog task create "Feature" --dod "Run tests"` |
| Create without DoD defaults | `backlog task create "Feature" --no-dod-defaults` |
| Create with notes | `backlog task create "Feature" --notes "Started initial research"` |
| Create with final summary | `backlog task create "Feature" --final-summary "Completion summary"` |
| Create with deps | `backlog task create "Feature" --dep task-1,task-2` |
| Create with refs | `backlog task create "Feature" --ref https://docs.example.com --ref src/api.ts` |
| Create with docs | `backlog task create "Feature" --doc https://design-docs.example.com --doc docs/spec.md` |
| Create sub task | `backlog task create -p 14 "Add Login with Google"`|
| Create (all options) | `backlog task create "Feature" -d "Description" -a @sara -s "To Do" -l auth --priority high --ac "Must work" --notes "Initial setup done" --dep task-1 --ref src/api.ts --doc docs/spec.md -p 14` |
| List tasks  | `backlog task list [-s <status>] [-a <assignee>] [-p <parent>] [--labels <labels>] [--search <query>] [--limit <n>]` |
| Ask a question | `backlog task ask task-7 "Which time zone?" --author @sam` |
| Find open questions | `backlog task list --needs-feedback --plain` |
| Answer Q1 | `backlog task answer task-7 1 "Use UTC." --author @alex` |
| List filtered | `backlog task list --labels frontend,bug --search "login" --limit 10 --plain` |
| List in windows | `backlog task list --max-count 20 --skip 20 --plain` |
| Count tasks | `backlog task list --status "To Do" --count` |
| List as JSON | `backlog task list --status "To Do" --json` |
| Watch as JSON | `backlog task list --json --watch` |
| List by parent | `backlog task list --parent 42` or `backlog task list -p task-42` |
| View detail | `backlog task 7` (interactive UI, press 'E' to edit in editor) |
| View (AI mode) | `backlog task 7 --plain`                           |
| View as JSON | `backlog task 7 --json` |
| Edit        | `backlog task edit 7 -a @sara -l auth,backend`       |
| Replace documentation | `backlog task edit 7 --doc docs/spec.md --doc docs/api.md` |
| Add documentation | `backlog task edit 7 --add-doc doc-1 --add-doc docs/api.md` |
| Preview attachment cleanup | `backlog task normalize-docs TASK-1 --preview --json` |
| Apply the reviewed result | `backlog task normalize-docs TASK-1 --expected-impact <revision>` |
| Remove documentation | `backlog task edit 7 --remove-doc docs/spec.md` |
| Clear documentation | `backlog task edit 7 --clear-docs` |
| Add plan    | `backlog task edit 7 --plan "Implementation approach"`    |
| Add AC      | `backlog task edit 7 --ac "New criterion" --ac "Another one"` |
| Add DoD     | `backlog task edit 7 --dod "Ship notes"` |
| Remove AC   | `backlog task edit 7 --remove-ac 2` (removes AC #2)      |
| Remove multiple ACs | `backlog task edit 7 --remove-ac 2 --remove-ac 4` (removes AC #2 and #4) |
| Check AC    | `backlog task edit 7 --check-ac 1` (marks AC #1 as done) |
| Check DoD   | `backlog task edit 7 --check-dod 1` (marks DoD #1 as done) |
| Check multiple ACs | `backlog task edit 7 --check-ac 1 --check-ac 3` (marks AC #1 and #3 as done) |
| Uncheck AC  | `backlog task edit 7 --uncheck-ac 3` (marks AC #3 as not done) |
| Uncheck DoD | `backlog task edit 7 --uncheck-dod 3` (marks DoD #3 as not done) |
| Mixed AC operations | `backlog task edit 7 --check-ac 1 --uncheck-ac 2 --remove-ac 4` |
| Mixed DoD operations | `backlog task edit 7 --check-dod 1 --uncheck-dod 2 --remove-dod 4` |
| Add notes   | `backlog task edit 7 --notes "Completed X, working on Y"` (replaces existing) |
| Append notes | `backlog task edit 7 --append-notes "New findings"` |
| Add comment | `backlog task edit 7 --comment "Question for review" --comment-author @sara` |
| Add final summary | `backlog task edit 7 --final-summary "Completion summary"` |
| Append final summary | `backlog task edit 7 --append-final-summary "More details"` |
| Clear final summary | `backlog task edit 7 --clear-final-summary` |
| Add deps | `backlog task edit 7 --add-dep task-1 --add-dep task-2` |
| Remove a dependency | `backlog task edit 7 --remove-dep task-2` |
| Change modified files | `backlog task edit 7 --add-modified-file src/app.ts --remove-modified-file src/old.ts` |
| Clear lists | `backlog task edit 7 --clear-deps --clear-assignees --clear-modified-files` |
| Set due date | `backlog task edit 7 --due-date 2026-08-10` |
| Clear due date | `backlog task edit 7 --clear-due-date` |
| Archive     | `backlog task archive 7` (move a task in any status off the board) |
| Restore     | `backlog task restore 7` (move an archived task back to the board) |
| Delete      | `backlog task delete 7` (permanently remove an archived task and release its ID once no other branch or worktree still holds the task) |

Mark finished work Done (or the configured final status). During periodic cleanup, Archive moves it off the board; Archive also takes canceled, duplicate, or invalid work off the board at any time. An archived task keeps its ID, its record, and every dependency and reference to it. It stays readable with `backlog task view`, where its status line ends in `(archived)`, and it is read-only. A dependency on an archived task counts as satisfied only when that task is in the final status.

`backlog task restore` moves an archived task back to the board with the same ID and the status it had. Archived tasks cannot be edited: `backlog task edit` on one fails and names the restore command, so restore the task first.

Deleting a task takes two steps: archive it, then run `backlog task delete`. Delete permanently removes the archived task and releases its ID once no other branch or worktree still holds the task, so a later task can receive it. It removes the dependencies and references other tasks and drafts hold to the deleted task and prints the tasks and drafts it changed. Interactive deletion asks for confirmation. JSON output and non-interactive scripts do not prompt. A task that is not archived is not deleted, and neither is a task whose subtasks still exist, as tasks or as drafts.

Projects that still hold tasks in a `completed` folder keep working: those tasks are read as archived tasks. `backlog doctor` reports them, and `backlog doctor --fix` moves them into `archive/tasks` without changing file names or IDs. If two records claim one task ID, `backlog doctor` reports the pair and `--fix` gives one of them a new ID; a task on the board always keeps its ID.

### Task list order

Without `--sort`, `task list` orders tasks by ordinal, then priority, then ID: tasks that have an ordinal come first, lowest ordinal first, and priorities rank in the configured order. `--sort priority`, `--sort id`, and `--sort ordinal` order by that field and then by ID. Plain output groups the ordered tasks by status in the configured status order, except that `--sort priority` prints one flat list; `--json` returns the ordered tasks as one flat array. The interactive list shows the same tasks in the same order and status groups as `--plain` for the same options, and MCP `task_list`, which has no sort option, uses the order without `--sort`.

### Paging long lists

`task list`, `search`, `draft list`, `milestone list`, `doc list`, and `doc search` print every match by default. `--max-count <n>` prints at most `n` items and `--skip <n>` leaves out the first `n`, as in `git log`. Both apply after filtering, sorting, and `--limit`. `task list` takes the window from the sorted list, so `--plain` and `--json` select the same tasks; plain output then groups only those tasks by status, as it does for `--limit`, unless `--sort priority` prints one flat list. The other lists take the window in the order their output prints: plain `search` prints tasks, then documents, and `milestone list` prints active milestones before completed ones. Each list has a stable order: tasks and drafts break ties by ID, documents sort by title and then path, search results by score and then corpus order, and milestones follow their files and then the tasks that name them. So consecutive windows of an unchanged backlog neither overlap nor leave items out. With `--json`, `search` windows its results in relevance order, so read all windows of a search in one output mode. The options print text instead of opening an interactive view.

Output cut by a window ends with the shown range, the total, and the command that prints the following items:

```text
Showing 21-40 of 57 items. Next: backlog task list --status 'To Do' --max-count 20 --skip 40
```

The last window has no `Next:` part, and a `--skip` past the end prints only `Showing 0 of 57 items.` Output that is not cut has no footer. `--count` prints only the number of items the same command would list, as `grep --count` does; it cannot be combined with `--json`. There are no short forms because `-m` already means `--milestone`. `--limit` keeps its behavior: it silently shortens the list before any window applies.

Task comments are append-only discussion entries with optional author labels. Use comments for review questions and collaboration notes; use implementation notes for execution progress and final summary for PR-ready completion notes. Comment bodies may contain Markdown, but standalone `---` lines are reserved as comment delimiters.

Task and milestone due dates are calendar days stored as `YYYY-MM-DD`. Use a plain date such as `2026-08-10`; a due date carries no time and no timezone.

### Reviewing changes

Use `backlog task demote 7 --preview --json` or `backlog task delete 7 --preview --json` (archived tasks only). The preview reserves no ID. Each `affected` entry identifies the record, whether a dependency or reference will be removed, and whether the task becomes ready. To apply that review, repeat the same operation with `--expected-impact <revision>` using the returned `revision` in place of `--preview`. Review again if it has changed. Interactive demotion asks before removing links. Both conversions report the old and new IDs. Promoting a draft does not restore removed links.

`backlog task view 7 --plain` shows recorded transitions. In `--json`, `task.workflowHistory` lists UTC events in file order. Each may include a status change and checked or unchecked AC and DoD numbers from that save. A missing history or empty array means earlier changes are unknown. Older clients and direct edits may leave gaps. Repair an invalid `workflow_history` before editing. List and search results omit this field.

### Stable JSON output

Use `--json` when a script or integration needs structured output:

```bash
backlog task list --status "To Do" --json | jq '.tasks[] | .id'
backlog task view BACK-7 --json | jq '.task.acceptanceCriteria'
backlog task BACK-7 --json
backlog search "authentication" --json | jq '.results[] | [.type, .data.id]'
```

Use `backlog task list --json --watch` to receive the full matching list immediately, then a full replacement whenever its JSON result changes. Every response uses exactly the same fields, envelope, indentation, and trailing newline as `task list --json`. Read successive complete JSON values, not individual lines or the whole stream as one document. For example:

```bash
backlog task list --json --watch | jq --unbuffered -c '.tasks'
```

Each response replaces the subscriber's previous list, including an empty `tasks` array. Filters, sorting, limits, and local editable task scope are unchanged; archived tasks, drafts, and other branches are not added to the list. Dependency and configuration changes can update derived fields or which tasks match. Unchanged results are suppressed, and rapid edits or slow consumers may coalesce intermediate states. The command reconciles periodically as well as on file notifications; this is a current-state subscription, not an edit history. Restart it to receive a fresh full list.

`--watch` requires `--json` and cannot be combined with `--plain`. Stop it with Ctrl+C or terminate the process; closing the output pipe also stops it. It also ends when the process that started it ends. A failure after earlier responses writes a diagnostic to stderr and exits nonzero without emitting a replacement for that failed read.

Each successful response is one pretty-printed JSON document followed by a newline. The top-level contract is versioned and identifies the command result:

| Command | Envelope |
|---------|----------|
| `task list --json` | `{ "schemaVersion": 1, "kind": "task-list", "tasks": [...] }` |
| `task view <id> --json` and `task <id> --json` | `{ "schemaVersion": 1, "kind": "task-view", "task": {...} }` |
| `draft list --json` | `{ "schemaVersion": 1, "kind": "draft-list", "drafts": [...] }` |
| `search [query] --json` | `{ "schemaVersion": 1, "kind": "search", "results": [...] }` |

Each acceptance criterion and Definition of Done item must fit on one logical line, including defaults. Repeat the flag for more items. Apply `--check-ac` and `--check-dod` with the status change to finish in one edit. Only pass `--force` with explicit user approval to leave items unchecked.

Use `--add-dep` and `--remove-dep` for individual dependencies and `--add-modified-file` and `--remove-modified-file` for individual paths. `--dep` and `--modified-file` replace the respective lists. Omit untouched fields. Use one operation per field, with add and remove allowed together for distinct values. Clear lists with `--clear-deps`, `--clear-assignees`, `--clear-refs`, `--clear-docs` or `--clear-modified-files`. Legacy empty arguments for assignees, dependencies, references and documentation still work with a warning. Use `--clear-content` alone to erase an existing document body.

Use `backlog milestone list --json --show-completed` to look up IDs. The version 1 `milestone-list` result includes `id`, `title`, `doneCount`, `total`, `isCompleted` and optional `dueDate`. Only assign an existing ID or a unique title. A null ID is a historical task value without a matching file. `task list --ready` selects unique tasks in the initial status with satisfied dependencies. Open questions are reported separately.

Task list and task search results use these compact fields: `id`, `title`, `status`, `archived`, `type`, `priority`, `project`, `assignees`, `reporter`, `labels`, `milestone`, `parentTaskId`, `acceptanceCriteriaCompleted`, `acceptanceCriteriaCount`, `references`, `modifiedFiles`, `ordinal`, `createdAt`, `updatedAt`, `dueDate`, `dependencies`, `needsFeedback`, `openQuestionCount`, `isBlocked` and `isReady`. `archived` is `true` for a task in the archive, which is read-only, and `false` for a task on the board. `acceptanceCriteriaCompleted` is the number of checked acceptance criteria and `acceptanceCriteriaCount` is the total; both are `0` when the task has no acceptance criteria. `project` reports the task's `project:` frontmatter and is `null` when the task has none. Setting or filtering by it requires a `projects:` list in the project config. `isReady` requires a unique, active task in the first configured status with all dependencies completed. Archived dependencies count by status. `isBlocked` reports unresolved or unfinished dependencies. Both may be false for work in progress. `needsFeedback` and `openQuestionCount` report open questions separately. Draft summaries omit both readiness flags.

Task view includes the same progress counts and `archived` alongside the full checklist and adds `path`, `description`, `dependencyGraph`, `readiness`, `references`, `documentation`, `modifiedFiles`, `subtasks`, `acceptanceCriteria`, `definitionOfDone`, `implementationPlan`, `implementationNotes`, `comments`, and `finalSummary`. `path` is relative to the project root. Checklist entries contain `index`, `text`, and `checked`. Comment entries contain `index`, `body`, `createdAt`, and `author`.

Task view also carries `dependencyGraph`, a property of the task detail that is derived from the whole visible corpus at read time and never stored in the Markdown file. `task.dependencies` stays the task's own list of direct dependency IDs, unchanged. `task.dependencyGraph` contains `root` (the selected task's ID), `nodes`, and `edges`. Each edge is `{ "from": ..., "to": ... }` and always points from the task that declares the dependency to the task it depends on, so `to` blocks `from`. Each node contains `id`, `title`, `status`, `state`, `completed`, `dependencyDepth`, and `dependentDepth`. The two depths are the shortest hop counts from the root: `0` is the root itself, `1` is a direct relationship, anything higher is transitive, and `null` means the node is not reachable in that direction. Nodes are listed root first and then by task ID, edges by `from` and then `to`. See "Dependency Management" for what the graph covers and how it reports identities it cannot resolve.

`readiness` explains the `isReady` field above it and comes from the same derivation. It contains `isReady`, `isBlocked`, `blockingDependencies` (dependencies that resolved to unfinished tasks), and `missingDependencies` (dependency IDs no single visible task claims). Both lists fail closed: an unknown or ambiguous dependency blocks instead of being treated as satisfied.

Search keeps relevance order and discriminates every result with `type` and `data`. Task data uses the compact task fields. Document data contains `id`, `title`, `type`, `path`, `tags`, `createdAt`, and `updatedAt`. Search scores are not part of the version 1 public contract.

When `--max-count` or `--skip` cuts a `task list`, `draft list`, or `search` result, the envelope also contains `total`, the number of items before the window, and `nextSkip`, the `--skip` value for the following items or `null` when none follow. Output that is not cut has neither field.

Absent scalar fields are `null`, and absent collections are `[]`. Date-only values remain `YYYY-MM-DD`; UTC date-times use RFC 3339. Internal fields, absolute paths, raw Markdown source objects, branch metadata, and search implementation details are not exposed.

`--json` and `--plain` are mutually exclusive. Explicit JSON mode is always noninteractive, including in a terminal. Without `--json`, existing interactive, explicit plain, and automatic non-TTY plain behavior is unchanged. One-shot errors leave stdout empty, write a concise message to stderr, and exit nonzero. Version 1 may gain backward-compatible fields, but removing, renaming, retyping, or changing documented field semantics requires a new `schemaVersion`.

### Replacing legacy sections without markers

Replacing or clearing an old description, plan, notes, or final summary can be refused when it has no section markers
and contains another `##` heading. That heading might belong to the section or start a separate section, so EasyBacklog
leaves the file unchanged instead of guessing. Unchanged content and appends remain supported and keep an ambiguous
section unmarked, so a later replacement still requires a person to choose its boundary.

Agents must stop and ask the user to repair the boundary; they must not edit task or draft files directly. A person
can add the markers named in the error around the intended body. For example, to replace notes while preserving a
separate Verification section:

```markdown
## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Old notes
<!-- SECTION:NOTES:END -->

## Verification

Evidence to keep
```

Put the end marker after any headings that belong to the notes, or before a heading that starts a separate section.
Keep all existing content while adding the markers, then retry the edit. The other marker IDs are `DESCRIPTION`,
`PLAN`, and `FINAL_SUMMARY`.

### Multi-line input (description/plan/notes/comments/final summary)

The CLI preserves input literally — `\n` sequences are not auto-converted. Use one of the following forms (recommended order for AI agents):

**1. Repeat `--append-*` for each line (works in every shell, including Claude Code / Codex / agent sandboxes):**

```bash
backlog task edit 7 --notes "First line"
backlog task edit 7 --append-notes "Second line"
backlog task edit 7 --append-notes "Third line"
```

**2. Real newlines inside double quotes (single command):**

```bash
backlog task create "Feature" --desc "Line1
Line2

Final paragraph"
```

The same shape works for `--plan`, `--notes`, `--comment`, `--final-summary`, and the `--append-*` variants.

**3. Shell-specific shorthand (interactive shells only — rejected by tree-sitter-based agent sandboxes, see [#595](https://github.com/MrLesk/Backlog.md/issues/595)):**

- **Bash/Zsh (ANSI-C quoting)**

  ```bash
  backlog task edit 7 --notes $'Line1\nLine2'
  ```

- **POSIX sh (printf substitution)**

  ```bash
  backlog task create "Feature" --desc "$(printf 'Line1\nLine2\n\nFinal paragraph')"
  ```

- **PowerShell (backtick-n)**

  ```powershell
  backlog task create "Feature" --desc "Line1`nLine2`n`nFinal paragraph"
  ```

### Literal backticks in task text

When task text includes Markdown code spans, quote it so the shell passes the backticks literally. Unescaped backticks in double-quoted or unquoted arguments are command substitution in many shells, and EasyBacklog cannot recover the original text after the shell has already executed it.

Use single-quoted CLI arguments for values that contain literal backticks:

```bash
backlog task create 'Document `backlog init` setup' \
  --ac 'Instructions mention `backlog init --defaults` literally'
```

If single quotes are not practical in your shell, escape each literal backtick before running the command. Do not rely on EasyBacklog to sanitize accidental command output after substitution.

### Task questions

Use `task ask` when you need an explicit answer. `task view <id> --plain` shows the question numbers. Each question accepts one answer. Append a new question for a follow-up. Both commands accept an optional `--author` and store Markdown in the task’s Questions & answers section. A question changes neither the workflow status nor dependency readiness. Task list JSON includes `needsFeedback` and `openQuestionCount`. Detail JSON adds `questions`, each with its number in `index` and an `answer` or `null`. Task search includes questions and answers.

In the interactive task list, press U to filter tasks awaiting feedback or W to ask or answer. Use Ctrl+S to submit. The board also supports U.

## Milestone Management

Milestones are managed through milestone files. Use CLI commands instead of editing milestone markdown directly so IDs, filenames, task references, and archive state stay consistent.

| Action | Example |
|--------|---------|
| List milestone IDs and progress | `backlog milestone list --show-completed --json` |
| List milestones | `backlog milestone list --plain` |
| List completed milestones too | `backlog milestone list --show-completed --plain` |
| Add milestone | `backlog milestone add "Release 1.0"` |
| Add with description | `backlog milestone add "Beta" --description "Beta scope"` |
| Add with due date | `backlog milestone add "Beta" --due-date 2026-08-10` |
| Rename and update tasks | `backlog milestone rename "Release 1.0" "Release 2.0"` |
| Set due date without renaming | `backlog milestone rename "Release 1.0" "Release 1.0" --due-date 2026-08-10` |
| Clear due date | `backlog milestone rename "Release 1.0" "Release 1.0" --clear-due-date` |
| Rename without task updates | `backlog milestone rename m-1 "Release 2.0" --no-update-tasks` |
| Remove and clear task milestones | `backlog milestone remove "Release 1.0"` |
| Remove and keep task values | `backlog milestone remove "Release 1.0" --task-handling keep` |
| Remove and reassign tasks | `backlog milestone remove "Release 1.0" --task-handling reassign --reassign-to "Release 2.0"` |
| Archive milestone | `backlog milestone archive m-1` |

`milestone remove` task handling modes are `clear` (default), `keep`, and `reassign`. `--reassign-to` is required when using `--task-handling reassign`, and the target must be an active milestone file.

## Search

Find tasks and documents across your entire backlog with fuzzy search:

| Action             | Example                                              |
|--------------------|------------------------------------------------------|
| Search tasks       | `backlog search "auth"`                        |
| Filter by status   | `backlog search "api" --status "In Progress"`   |
| Filter by priority | `backlog search "bug" --priority high`        |
| Require all task labels | `backlog search "api" --labels red,blue --json` |
| Combine filters    | `backlog search "web" --status "To Do" --priority medium` |
| Plain text output  | `backlog search "feature" --plain` (for scripts/AI) |
| JSON output        | `backlog search "feature" --json` (for structured integrations) |
| Find by modified file | `backlog search --modified-file src/path.ts --plain` |
| Page results       | `backlog search "api" --max-count 20 --skip 20 --plain` |

**Search features:**
- **Fuzzy matching** -- finds "authentication" when searching for "auth"
- **Modified-file lookup** -- tasks can record project-root-relative modified files; find them later with `--modified-file`
- **Interactive filters** -- refine your search in real-time with the TUI
- **Live filtering** -- see results update as you type (no Enter needed)

Task filters match any selected status and require all selected labels, case-insensitively. For example, `backlog task list --status "To Do,In Progress" --labels red,blue --plain`. Web task lists and search now require every selected label too. Web queries accept repeated and comma-separated values.

## Draft Workflow

| Action      | Example                                              |
|-------------|------------------------------------------------------|
| Create draft | `backlog task create "Feature" --draft`             |
| Inspect draft promotion | `backlog draft promote DRAFT-1 --preview --json` shows the allocated target and affected records. Pass its revision to `backlog draft promote DRAFT-1 --expected-impact <revision>` to reject stale previews. Exact structured references follow the new ID. |
| Draft flow  | `backlog draft create "Spike GraphQL"` → `backlog draft promote 3.1` |
| Demote to draft| `backlog task demote <id>` |

## Dependency Management

Manage task dependencies to express execution order:

| Action      | Example                                              |
|-------------|------------------------------------------------------|
| Add dependencies | `backlog task edit 7 --add-dep task-1 --add-dep task-2`     |
| Replace dependencies | `backlog task edit 7 --dep task-1,task-5,task-9`    |
| Create with deps | `backlog task create "Feature" --dep task-1,task-2` |
| View dependencies | `backlog task 7` (shows dependencies in task view)  |
| Validate dependencies | Use task commands to automatically validate dependencies |

**Dependency Features:**
- **Automatic validation**: verifies that referenced dependency tasks exist
- **Flexible formats**: Use `task-1`, `1`, or comma-separated lists like `1,2,3`
- **Completion tracking**: See which dependencies are blocking task progress

### Dependency graph in task detail

Task detail shows the whole dependency context around the selected task, under `Dependency Graph`, directly above the description. It is derived and read-only, and it replaces the raw `Dependencies:` ID list in plain output: the graph names the same direct dependencies and resolves their titles, status, and everything behind them.

Every plain task output uses this one layout, so `task create --plain`, `task edit --plain`, `task view --plain`, and the MCP task results all render identically. `--json` is unaffected: `task.dependencies` remains the editable direct list alongside `task.dependencyGraph`.

```text
Dependency Graph:
--------------------------------------------------
Depends on (1 direct, 2 total):
└─ BACK-2 - Parser rewrite [In Progress]
   └─ BACK-1 - Token schema [completed]

Dependents (2 direct, 2 total):
├─ BACK-8 - Migration guide [To Do]
└─ BACK-9 - Release checklist [To Do]
```

- **Edge direction.** A dependency edge points from the task that declares it to the task it depends on, so the task it points at blocks the task it comes from.
- **Direct versus transitive.** `Depends on` lists everything the selected task transitively depends on; `Dependents` lists everything that transitively depends on it. Nesting shows the distance: the outermost entries are direct relationships and everything indented below them is transitive. The heading counts both, as `N direct, M total`.
- **Dependents.** "Dependents" means the tasks this one blocks. It is the reverse of the task's own dependency list, and nothing on it is editable from here; change it on the task that declares it.
- **Visibility.** The graph resolves against exactly what task detail can already see: the current checkout including archived tasks for the CLI, TUI, and MCP, and the configured cross-branch corpus in the browser. An archived task keeps its ID, so a dependency on it keeps resolving; it reads as `[completed]` only when it is in the final status and keeps blocking otherwise.
- **Cycles and repeats.** Every task appears once. A relationship that points back into the branch above it is marked `(cycle)`, and a task already shown elsewhere in the same section is marked `(shown above)` rather than being expanded again.
- **Unresolved identities.** `unknown task ID` means no visible task claims that ID. `ambiguous task ID` means more than one record claims it, so nothing is chosen. Neither is ever treated as satisfied, and the graph never traverses past one, so anything behind it is left out rather than reported as resolved. Diagnose and repair duplicate IDs with `backlog doctor` before trusting a graph that reports one.

## Board Operations

| Action      | Example                                              |
|-------------|------------------------------------------------------|
| Kanban board      | `backlog board` (interactive UI, press 'E' to edit in editor) |
| Export board | `backlog board export [file]` (exports Kanban board to markdown) |
| Export with version | `backlog board export --export-version "v1.0.0"` (includes version in export) |

## Statistics & Overview

| Action      | Example                                              |
|-------------|------------------------------------------------------|
| Overview in plain text | `backlog overview --plain` (board progress, open questions, current, ready, blocked and completed tasks, proposed decisions and drafts) |
| Period activity | `backlog statistics --days 30 --plain` or `--json`. Accepts 1–3650 days or `all` (default). UTC activity counts each task with an observed completion once, even after reopening. Missing completion dates are excluded from durations. Waiting and blocked counts always use current records. |
| Board by milestone | `backlog board --milestones`. In move mode, use `[` and `]` to change the target milestone, Enter to confirm, Esc to cancel. |
| Project overview | `backlog overview` (interactive TUI showing project statistics) |

## Web Interface

| Action      | Example                                              |
|-------------|------------------------------------------------------|
| Web interface | `backlog browser` (launches the local-machine-only web UI on `127.0.0.1:6420`) |
| Web custom port | `backlog browser --port 8080 --no-open` |

The home page opens the project overview. Follow the project name to return home, `/board` for the board, or `/tasks?needsFeedback=true` for open questions.

The Web UI listens only on `127.0.0.1`; it is not reachable from other devices on the LAN or VPN.

Use `backlog browser --help` for browser startup options. For a background process, run `backlog browser --no-open --non-interactive` under your operating system's process manager.

## Documentation

| Action      | Example                                              |
|-------------|------------------------------------------------------|
| Create doc | `backlog doc create "API Guidelines"` |
| Create with path | `backlog doc create "Setup Guide" -p guides/setup` |
| Create with type | `backlog doc create "Architecture" -t guide` |
| Create a decision with a template | `backlog doc create "Database choice" --type decision` |
| Change only the decision status | `backlog doc update doc-1 --status accepted` |
| Update content | `backlog doc update doc-1 --content "Updated markdown"` |
| Update metadata/path | `backlog doc update doc-1 --title "Setup Handbook" -t guide --tags setup,runbook -p guides` |
| List docs | `backlog doc list` |
| Search docs | `backlog doc search "architecture" --limit 5` |
| View doc | `backlog doc view doc-1` |
| Archive doc | `backlog doc archive doc-1` (move the document to `backlog/archive/docs/`; its ID stays reserved and it becomes read-only) |
| Restore doc | `backlog doc restore doc-1` (move an archived document back to `backlog/docs/` with the same ID) |
| Delete doc | `backlog doc delete doc-1` (archived documents only; no prompt; removes the file but linked IDs stay reserved) |

- Document IDs are global across all subdirectories under `backlog/docs`. You can organize files in nested folders (e.g., `backlog/docs/guides/`), and `backlog doc list` and `backlog doc view <id>` work across the entire tree.
- Create and move documents, including decisions, in visible directories. Paths like `v1.1` and `.` work. Hidden subdirectories like `guides/.hidden` cannot be indexed and are rejected before writing.
- Store attachments in `documentation` as document IDs (including decisions), project-relative file paths or HTTP(S) URLs. Keep issues and PRs in `references`. A document ID survives moves and archival.
- Older spellings such as `#DOC-01`, legacy document references and uniquely matched document paths are recognized on read. To migrate one active task or draft, compare `before` and `after` from `task normalize-docs <id> --preview --json`, then supply its `revision` to `--expected-impact`. Preview again if the record or conversion changed. No other record is updated.
- Use `backlog doc create "New Guide" -p guides` to create a document in a docs subdirectory. The created output includes the persisted docs-relative file path, such as `backlog/docs/guides/doc-1 - New-Guide.md`.
- Use `backlog doc update doc-1 --content "Updated markdown"` to update document content. Add `--title`, `-t/--type`, `--tags`, or `-p/--path` to update metadata or move the document while preserving omitted fields.
- Use `backlog doc search "query"` for scoped document search with plain text output that includes document IDs and follow-up `backlog doc view <docId>` commands. Use `--limit <number>` to cap results.
- Use `backlog doc archive doc-1` to archive a document you no longer need. Its file moves unchanged to the same relative path under `backlog/archive/docs/`, and its ID stays reserved, so no new document receives it. An archived document leaves `backlog doc list` and search, stays viewable with `backlog doc view <docId>`, and is read-only: `backlog doc update` on it fails until it is restored. Archiving changes no task. The command prints the tasks and drafts whose documentation list names the moved file, so you can update them.
- Use `backlog doc restore doc-1` to bring an archived document back. Its file moves unchanged to the same relative path under `backlog/docs/`, and it keeps its ID and can be updated again. A file already at that path is never replaced.
- Removing a document takes two steps: `backlog doc archive doc-1`, then `backlog doc delete doc-1`. Delete works only on an archived document and asks no question. It removes the file from `backlog/archive/docs/` (a file that is a symbolic link is removed as a link) and releases the ID once no file, branch or document attachment reserves the number. Delete changes no task: it prints the tasks and drafts that link to the deleted ID or name the original or archived file path.
- Document paths are always relative to the docs directory. Absolute paths and traversal segments such as `..` are rejected.

Document updates automatically keep unknown top-level YAML frontmatter keys, including their written values and comments. No configuration is needed. If preserving a YAML reference would break it or prevent applying a change to a Backlog-owned field, the save fails with a clear error and leaves the file and path unchanged. For example, `owner: *name` refers to the value marked with `&name`; edit that reference or its anchor in the file before trying again.

### Decision documents

Use `--type decision` for a choice shared across tasks. With no `--content`, creation fills in Background, Alternatives, Decision, Rationale, Consequences, and Related tasks. Providing content uses your Markdown instead. The web editor inserts the template in the current interface language when you select Decision record with an empty body.

Use `--status proposed|accepted|rejected|superseded` on create or update. New decisions default to `proposed`. The status is stored in `decision_status` in the Markdown frontmatter. `doc list --plain` and `doc search` show it. Updating only the status preserves the body. Changing an existing document to a decision preserves its text and ID. Changing it to another type removes the decision status. Other types do not accept `--status`.

Use `backlog doc update doc-1 --superseded-by doc-2` to set the older decision to `superseded` and store the replacement ID in `superseded_by`. The new decision must exist and be active. Self-links and cycles are rejected. An empty string clears the link and leaves the status alone. Leaving the superseded state or changing the document type also clears the link. The web view derives reverse links from active decisions. If a replacement is deleted, its ID stays reserved while an active or archived decision still names it in `superseded_by`.

### Reviewing decisions

The Decisions page (`/decisions`), `backlog decision` and the document commands share the same Markdown documents and `doc-…` IDs. Use the IDs returned by your project in place of these examples.

```bash
backlog decision list --status accepted --search "UTC" --json
backlog decision view doc-1
backlog decision create "Use UTC for exports"
backlog decision accept doc-2
backlog decision supersede doc-1 --by doc-2
backlog decision history doc-1
```

- `list` searches active decisions by ID, title, body, tags and source task. `history` follows replacements in both directions, shows tasks linked to the selected record and reports a current decision only if the final record is accepted and active. A missing replacement is reported explicitly.
- `create` starts a proposal. Supply `--content` to replace the template. Use `accept`, `reject` or `supersede … --by …` only for an explicitly confirmed choice. Superseding a record leaves the replacement's status unchanged.
- `backlog task promote-answer TASK-1 2` creates a proposal from the second question and its recorded answer. Optional `--title` and `--decision` override the suggested text. The source question stays intact. Repeating the operation returns the existing decision, even if archived.
- To associate an existing decision, use `backlog task create "Update exports" --doc doc-2` or `backlog task edit TASK-1 --add-doc doc-2`. Use the decision's document ID in `documentation`. Explicit `doc-N` attachments and legacy references in local tasks and drafts, including archived records, reserve that number even after the document is deleted.
- These decision commands and `task promote-answer` support `--json`. Read commands also support `--plain`.

### Migrating legacy decision records

The current `decision` commands operate on decision documents. Legacy standalone IDs and `/decisions/<legacy-id>` links do not resolve to new documents. Preserve the original status when migrating a shared decision.

```bash
backlog doc create "Database choice" --path decisions --type decision --status accepted --content "Original Markdown here"
```

Upgrading does not migrate or delete legacy files under `backlog/decisions/` or `backlog/archive/decisions/`. To migrate a record, copy its full body into a document and include its original ID, date, and status in that body. Use the document ID returned by `doc create`; update task documentation entries, body references, and old `/decisions/...` links to the replacement. Archive the replacement with `backlog doc archive <document-id>` if the original was archived. Verify the content and references before removing any legacy files. The `decision` task prefix remains reserved to prevent old IDs from being reused as task IDs.

## Agent Instructions

| Action                                          | Example                                              |
|-------------------------------------------------|------------------------------------------------------|
| Open the local CLI documentation entry point | `backlog` |
| List workflow guides | `backlog instructions` |
| Required first read for task workflow | `backlog instructions overview` |
| Read a detailed workflow guide | `backlog instructions task-execution` |
| Update CLI agent instruction files | `backlog agents --update-instructions` (updates CLAUDE.md, AGENTS.md, GEMINI.md, .github/copilot-instructions.md) |

## Maintenance

| Action      | Example                                                                                      |
|-------------|----------------------------------------------------------------------------------------------|
| Cleanup done tasks | `backlog cleanup` (archive old finished tasks to clean up the kanban board; asks for an age, so its input and its output must both be an interactive terminal) |

Full help: `backlog --help`

---

## Sharing & Export

### Board Export

Export your Kanban board to a clean, shareable markdown file:

```bash
# Export to default EasyBacklog.md file
backlog board export

# Export to custom file
backlog board export project-status.md

# Force overwrite existing file
backlog board export --force

# Export to README.md with board markers
backlog board export --readme

# Include a custom version string in the export
backlog board export --export-version "v1.2.3"
backlog board export --readme --export-version "Release 2024.12.1-beta"
```

Perfect for sharing project status, creating reports, or storing snapshots in version control.

---

## Shell Tab Completion

EasyBacklog can install tab completion for bash, zsh, fish, and PowerShell.

**Quick Installation:**
```bash
# Auto-detect and install for your current shell
backlog completion install

# Or specify shell explicitly
backlog completion install --shell bash
backlog completion install --shell zsh
backlog completion install --shell fish
backlog completion install --shell pwsh
```

**What you get:**
- Command completion: `backlog <TAB>` → shows all commands
- Dynamic task IDs: `backlog task edit <TAB>` → shows actual task IDs from your backlog
- Smart flags: `--status <TAB>` → shows configured status values
- Context-aware suggestions for priorities, labels, and assignees

Full documentation: See [completions/README.md](completions/README.md) for detailed installation instructions, troubleshooting, and examples.

Create a document with its body in one step: `backlog doc create "Guide" --content "Initial markdown"`. Omit `--content` to use the selected type's English Markdown template. The default type is `other`. Pass `--content ""` for a blank document and real newlines for multiline Markdown. Changing the type with `doc update` preserves the body unless you supply new content. Use `backlog doc update doc-1 --clear-content` to clear an existing body. Combining it with `--content` is an error. An empty update argument still works with a deprecation warning.
