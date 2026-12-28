# Read This First

At the beginning of each conversation, read [MANIFESTO.md](MANIFESTO.md) in the
repository root before doing anything else. It is the project's constitution: who
EasyBacklog serves, its core loop, source of truth, surface hierarchy, interface posture,
design principles, boundaries, and risks. All architecture and product decisions must
align with it.

If a request appears to conflict with the manifesto, or would materially change a
principle in it, surface the conflict and ask Alex rather than silently proceeding. Do
not edit the manifesto as a side effect of implementation; changes to it require an
explicit product decision.

When you're working on a task, you should assign it yourself: -a @{your-name}

In addition to the rules above, please consider the following:
At the end of every task implementation, try to take a moment to see if you can simplify it. 
When you are done implementing, you know much more about a task than when you started.
At this point you can better judge retrospectively what can be the simplest architecture to solve the problem.
If you can simplify the code, do it.

## Simplicity-first implementation rules

- Prefer a single implementation for similar concerns. Reuse or refactor to a shared helper instead of duplicating.
- Keep APIs minimal. Favor load + upsert over load/save/update, and do not add unused methods.
- Avoid extra layers (services, normalizers, versioning) unless there is an immediate, proven need.
- Keep behavior consistent across similar stores (defaults, parse errors, locking). Divergence requires a clear reason.
- Don't add new exported helpers just to compute a path; derive from existing paths or add one shared helper only when reused.

## UI descriptions

Do not add subtitles, helper text, or descriptive copy beneath headings, labels, cards, or settings by default. Prefer
one concise, self-explanatory heading or label. Only add supporting copy when the user explicitly asks for it or when it
is necessary to prevent misunderstanding or error, and never use it to restate the heading.


## Commands

### Development

- `bun i` - Install dependencies
- `bun run check:types` - Type-check code with Bun
- `bun run check .` - Run all Biome checks (format + lint)
- `bun run build` - Build the CLI tool
- `bun run cli` - Uses the CLI tool directly

### Testing

- `bun run test` - Run all tests (applies the same test timeout CI uses)
- `bun test --timeout=10000 <filename>` - Run specific test file

### Configuration Management

- `bun run cli config list` - View all configuration values
- `bun run cli config get <key>` - Get a specific config value (e.g. defaultEditor)
- `bun run cli config set <key> <value>` - Set a config value with validation

## Core Structure

- **CLI Tool**: Built with Bun and TypeScript as a standalone CLI (`bun run build`)
- **Source Code**: Located in `/src` directory with modular TypeScript structure
- **Task Management**: Uses markdown files in `backlog/` directory structure
- **Workflow**: Git-integrated with task IDs referenced in commits and PRs

## Agent POV

- Treat EasyBacklog as a shipped CLI/MCP binary that may be used from other repositories where agents cannot inspect this source tree.
- EasyBacklog is not a supported JavaScript or TypeScript library API for external consumers. Do not treat exported source symbols, classes, or methods in `/src` as stable public interfaces unless they are explicitly documented in shipped CLI/MCP/instruction surfaces.
- Use only the stable public surface—CLI behavior, MCP tools/resources and schemas,
  configuration, CLI help, and shipped instruction files—when deciding what external
  agents can rely on or evaluating compatibility. Internal TypeScript exports are
  implementation details unless public docs explicitly promise them.
- Do not assume external agents know internal implementation details, constants, or source-only conventions.
- When reviewing changes, do not ask for compatibility shims just because a source-level method exists or was removed. Only preserve compatibility for behavior that is part of the documented CLI, MCP, config, or instruction contract.
- If a convention matters for agent behavior, document it in the public MCP/instruction surface rather than relying on source-code discovery.

## Maintainer Workflow Guardrails

- Treat GitHub issues as reports, proposals, or evidence, not implementation specs. Do not automatically implement the requested solution; first evaluate whether the change fits EasyBacklog's public CLI/MCP/instruction surface and current documented behavior.
- Escalate ambiguous product behavior to Alex before implementation. For example, pause before deciding whether ordinal-only task ordering changes should update edit metadata.
- PRs should normally link to a scoped issue first. If a broad feature PR or request has no issue, ask for an issue or discussion before implementation rather than turning the PR into the scope definition.
- Investigations should not create implementation PRs by default. Leave findings as comments, reports, or notes unless a narrow accepted fix is clear.
- Use the documented `backlog task create` workflow for task creation. Do not manually edit task files, pick IDs, pre-reserve IDs, or create coordination-only IDs as a workaround; rely on the CLI allocator and lock to assign task IDs.
- When acting publicly on Alex's behalf, use neutral maintainer language and identify yourself as `Alex's Agent:` if identification is needed. Do not reveal private strategy, roadmap, or status framing; keep scope decisions grounded in the project's public docs and shipped behavior.

## Code Standards

- **Runtime**: Bun with TypeScript
- **Formatting**: Biome with tab indentation and double quotes
- **Linting**: Biome recommended rules
- **Testing**: Bun's built-in test runner
- **Pre-commit**: Husky + lint-staged automatically runs Biome checks before commits

The pre-commit hook automatically runs `biome check --write` on staged files to ensure code quality. If linting errors
are found, the commit will be blocked until fixed.

## Git Workflow

### Repository boundaries

- Work and commit only in the EasyBacklog checkout whose `origin` is `github.com/DaSH233/EasyBacklog`. Use `origin` explicitly for all pushes, including branch cleanup. Keep `remote.pushDefault` set to `origin` and the GitHub CLI default set to `DaSH233/EasyBacklog`.
- Use `upstream` (`MrLesk/Backlog.md`) only to fetch and compare upstream changes. Keep its push URL set to `disabled://upstream`. Never write to that repository, including through another remote, a direct URL, GitHub CLI or the API.
- Before committing, pushing or releasing, check the working tree with `git rev-parse --show-toplevel` and inspect `git remote -v` and `git remote get-url --push --all origin`. Every `origin` URL must point to `DaSH233/EasyBacklog`. Stop and report any conflicting or ambiguous target before writing.
- Explicitly target `DaSH233/EasyBacklog` for GitHub writes, including PRs, issues, workflow runs, tags and releases. Use `-R DaSH233/EasyBacklog` where supported or the explicit repository API path.

### Commits and branches

- **Branching**: Use feature branches when working on tasks (e.g. `tasks/back-123-feature-name`)
- **Committing**: Use the following format: `BACK-123 - Title of the task`
- **Commit links**: After each task-related commit, append its full commit URL to every corresponding task with `bun run cli task edit <id> --add-ref <url>`. Use the repository's actual remote URL and final commit SHA; preserve existing references and avoid duplicates. This task-metadata update is explicitly authorized even when automatic task management is disabled.
- **Recording links**: Record links after the implementation commit exists, then include the task-record changes in a subsequent commit when committing is authorized. Do not amend an implementation commit just to add its own URL: amending changes its SHA. A commit that only records these links does not need a link to itself. If the commit is not pushed, report that its remote link will become available after pushing.
- **Automatic merge and push**: When the user requests a commit, complete the authorized changes and required checks, record task commit links as described above, then run `git fetch origin`, integrate the work into an up-to-date `main` and run `git push origin main` without waiting for another request. Preserve independent commits and prefer a fast-forward merge. Do not squash, rewrite history, or force-push unless explicitly requested. A request to edit files alone does not authorize committing. An explicit request to stop before merging or pushing takes precedence.
- **Merged branch cleanup**: After confirming `origin/main` contains all commits from the working branch, delete that task's merged branches locally and on `origin` without another request. Preserve `main`, unrelated branches, and any branch with unmerged commits or an active worktree. Report any branch that cannot safely be removed.
- **Local configuration**: Leave `.codex/config.toml` untouched and exclude it from staging and commits unless the user explicitly authorizes changing this file. Stage only files belonging to the authorized work; preserve unrelated workspace changes throughout committing, merging, pushing, and cleanup.
- **Historical links**: Bind commits only when task IDs or reviewed changes establish the relationship. A shared implementation commit may belong to several tasks. Do not create tasks or guess associations solely to attach a commit; report commits without a matching task. Adding references alone does not reopen tasks or change their assignees or acceptance criteria.
- **Changed files**: Record actual local file changes in `modified_files`, without duplicating those paths in `references`. Keep external URLs and other context in references; when a planned file reference becomes a modified file, remove the duplicate reference through the CLI.
- **PR titles**: Use `{taskId} - {taskTitle}` (e.g. `BACK-123 - Title of the task`)
- **Github CLI**: Use `gh` whenever possible for PRs and issues

### Releases

1. After merging the reviewed changes, identify the approved commit on `main`. CI runs on pull requests and manual dispatch. Manual releases do not require a CI run.
2. Verify the approved commit matches `origin/main`. Run the GitHub Release workflow with `gh workflow run release.yml -R DaSH233/EasyBacklog --ref main -f tag=vMAJOR.MINOR.PATCH` using a new version. The default is a preview. Review the six binaries, SHA-256 checksums and Chinese notes.
3. Only for an authorized release, add `-f publish=true` and monitor the workflow through GitHub asset upload and version sync. npm publishing is paused.

Do not manually bump the root `package.json` version or start a release with a raw tag push.

<!-- BACKLOG.MD GUIDELINES START -->
<CRITICAL_INSTRUCTION>

## EasyBacklog Workflow

This project uses EasyBacklog for task and project management.

**At the beginning of each conversation in this project, run `backlog instructions overview` before answering or taking action. Re-read it only if you have not read it yet in the current conversation.**

Use the overview to decide whether to search, read, create, or update Backlog tasks.

Before task lifecycle actions, read the matching detailed guide:
- `backlog instructions task-creation` before creating or splitting tasks
- `backlog instructions task-execution` before planning, changing status or assignee, adding a plan or implementation notes, or implementing task work
- `backlog instructions task-finalization` before checking acceptance criteria, writing final summaries, or moving tasks to terminal statuses

Use `backlog <command> --help` before running unfamiliar commands. Help shows options, fields, and examples.

Do not edit Backlog task, draft, document, or milestone markdown files directly. Use the `backlog` CLI so metadata, relationships, and history stay consistent.

</CRITICAL_INSTRUCTION>
<!-- BACKLOG.MD GUIDELINES END -->

<!-- groma:start -->
## Groma

This project uses Groma. Before you scan, inspect, or curate architecture, or change files for a Backlog task, run `groma agent-instructions` and read the guide it names for that job. When it reports a first scan, ask the user whether they want you to curate the architecture. Do not edit Groma-owned architecture files directly.
<!-- groma:end -->
