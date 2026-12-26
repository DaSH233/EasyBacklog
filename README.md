# EasyBacklog

EasyBacklog 是一个本地任务管理工具，基于 Alex Gavrilescu 发起的 [Backlog.md](https://github.com/MrLesk/Backlog.md)。它沿用上游的 Markdown 任务格式、`backlog` 命令行和终端看板。你可以用命令行创建任务，在浏览器里查看或编辑同一条记录，也可以直接阅读项目中的任务文件。项目沿用 [MIT 许可证](LICENSE)。

当前 EasyBacklog 版本为 **1.0.0**。[项目仓库](https://github.com/DaSH233/EasyBacklog)

## 相对上游的主要改动

以下对照的是本仓库开发 EasyBacklog 时采用的 Backlog.md v1.55.3 基线。

| 改动 | 使用时能做什么 |
| --- | --- |
| Web 界面支持简体中文 | 在设置中切换 English 或简体中文，刷新后仍保留所选语言。切换只影响界面文字，任务正文和自定义状态保留原文。 |
| 统一归档页面 | 从侧栏进入「归档」，按任务、草稿、文档或里程碑分类搜索、预览和恢复。恢复保留原 ID，遇到冲突会提示；永久删除前可以核对所选记录。 |
| 任务与文档互相引用 | 在任务正文中写入 `doc-1` 或 `#doc-2`，Web 界面会链接到对应记录。在文档页也能看到哪些任务引用了它。 |
| 文档分类和搜索 | 侧栏按文档类型分组，组内保留目录层级。在「搜索文档」中输入编号、标题、正文、标签、路径或类型，多个关键词用空格分隔。 |
| 项目可控制 AI 自动管理任务 | 初始化时选择是否允许 AI 在开发过程中自动创建和更新任务。默认关闭时，仍可手动管理任务，也可明确要求 AI 操作指定任务。 |
| 提供 EasyBacklog Skill | 在 Codex 中调用 Skill 可以打开或复用当前项目的看板，并按项目设置和任务阶段读取相应指南。 |

## 项目概览与任务问答

打开 Web 首页即可查看看板完成比例、待回答问题、进行中和受阻任务、可开始的任务、待审决策、最近完成的任务和草稿。点击项目名称返回首页。`/board` 仍可直接打开看板。`backlog overview --plain` 在终端打印概览，`backlog overview` 保留原统计视图。

需要确认具体事项时，在任务详情中点击「提问」。对方可以从首页或「全部任务」的「待回答」筛选进入任务并回答。问答保存在原任务 Markdown 中，按任务独立编号，可搜索正文。每个问题只能回答一次，后续变更可继续提问。提问和回答都不会自动改变任务状态、负责人或依赖关系。

```bash
backlog task ask BACK-1 "导出日期使用哪个时区？" --author @codex
backlog task list --needs-feedback --plain
backlog task view BACK-1 --plain
backlog task answer BACK-1 1 "使用 UTC。" --author @alex
```

示例中的 `BACK-1` 和问题编号请替换为实际值。终端任务列表中按 `U` 切换待回答筛选，按 `W` 提问或回答。草稿转为正式任务后可提问。

## 统计与待处理事项

运行 `backlog statistics --days 30 --plain` 查看近 30 天的活动，脚本可用 `--json`。天数接受 1 至 3650 或 `all`，默认全部。网页可切换 7 天、30 天、90 天和全部，交互终端按 1 至 4 切换，按 Tab 选择面板。

期间新增按创建时间统计。期间曾完成按 UTC 窗口内有记录的完成事件统计，同一任务重开再完成只计一次。当前已完成数量包括已归档的完成项。缺少可靠历史的完成项标为「完成日期未知」，保留在总数中，不参与完成耗时计算。修改标题、归档都不会刷新完成日期。

待处理总数按有未答问题的任务、待审决策和活动草稿相加。同一任务有多个问题只计一次。「优先解除阻塞」显示完成一项工作可直接放行的任务数，不改变优先级或手排顺序。切换日期范围不改变当前待处理和受阻数量。

## 开工与完成

`backlog task list --ready --plain` 只列出处于首个工作流状态、编号唯一且所有依赖均已完成的看板任务。归档依赖按实际状态判断。进行中的任务可能既不可开工也未受阻。JSON 的 `dependencies`、`isReady`、`isBlocked` 与 `needsFeedback` 分别表示直接依赖、可开工、依赖受阻和待答问题。遇到同号冲突先运行 `backlog doctor` 查看诊断。

每条验收项和完成条件只占一行，可重复传入 `--ac` 或 `--dod`。进入最后一个工作流状态前会检查本次编辑后的清单。可以在同一条命令中勾选并完成，例如 `backlog task edit 7 --check-ac 1 --check-dod 1 -s Done`。网页和终端会请求确认。CLI 的 `--force` 与 MCP 的 `force: true` 只用于用户明确同意带未完成项结束任务的情况，未勾选项保持原样。

## 筛选、转换与任务历史

任务列表、搜索和网页看板按任一所选状态、全部所选标签筛选。原来网页选择多个标签会显示命中任一标签的任务，现在同时选择 `red`、`blue` 只显示同时带这两个标签的任务。批量移动按目标泳道排队，兼容用旧标题保存的里程碑，已归档的里程碑归入「无里程碑」。

```sh
backlog task list --status "To Do,In Progress" --labels red,blue --plain
backlog task demote 7 --preview --json
backlog task delete 9 --preview --json
backlog task view 7 --plain
```

转为草稿或永久删除已归档任务前，预览会列出哪些记录会失去依赖或引用、哪些任务将可开工。脚本可将预览返回的 `revision` 传给同一命令的 `--expected-impact`，关联变化时会停止写入。转换完成后请使用返回的新编号。草稿转正不会自动恢复旧依赖。终端任务查看器按 `d` 可转换所选记录，新建任务或草稿时按 Esc 可选择保留未保存的输入继续编辑。

网页任务详情展开「任务变更历史」，或用 `task view 7 --json` 查看 `task.workflowHistory`。创建任务、任务和草稿互转、状态变更、勾选和撤销清单项都会按操作记录。清单序号以当时的顺序为准。旧记录从首次观测到的变化开始，手工修改文件或混用旧版本可能留下空白。仅凭历史无法推断实际工时。

草稿转正前用 `backlog draft promote DRAFT-1 --preview --json` 核对目标编号及关联记录，再用 `backlog draft promote DRAFT-1 --expected-impact <revision>` 执行。精确引用会跟随新编号，普通正文、路径和网址保持原样。永久删除时，影响预览包含已归档草稿。永久删除里程碑会清除明确关联的里程碑字段，遇到重名歧义时先停止。普通归档保留关联。

批量归档时会在持锁后复核任务状态，跳过已经重开的任务。编辑期间切换 Git 分支会中止后续写入，请在目标分支上重新读取任务。外部编辑器自己保存的内容仍由编辑器管理。

## 增量修改与里程碑

运行 `backlog board --milestones` 在每个状态列中按里程碑分组。按 `m` 开始移动，左右键切换状态，上下键调整顺序，`[` 和 `]` 切换里程碑。移动到「无里程碑」可清空分配。用 Shift + 上下键定位其他任务，再按 Shift + M 加入或移出选区。按 Enter 确认，Esc 取消。

```sh
backlog task edit 7 --add-dep 2 --remove-dep 3
backlog task edit 7 --add-modified-file src/main.ts --remove-modified-file src/old.ts
backlog task edit 7 --clear-assignees --clear-deps --clear-modified-files
backlog milestone list --json --show-completed
backlog task edit 7 --milestone m-0
```

`--dep` 和 `--modified-file` 会替换对应列表。同一字段的替换、增删和清空操作不能混用。省略字段保留原值。旧版脚本中的空参数清空操作仍可用，CLI 会提示对应的清空选项。

分配里程碑时需提供已有编号或唯一标题。重名时用编号。历史任务中找不到对应记录的值仍可读取和保留。列表中的 `id: null` 表示仅在任务里出现的旧值。分支和归档中已占用的编号会保留，关闭远程操作后只查本地分支。

## 安全编辑

在浏览器中编辑任务、草稿或文档时，如果其他窗口、CLI 或 MCP 已修改同一份文件，编辑器会保留你的输入并提示有新版本。请先复制需要保留的内容，再点「刷新并放弃本地更改」。离开有未保存更改的文档或关闭页面时，浏览器会提示确认。

文档更新、归档、恢复和永久删除共用同一把锁。遇到文件正在修改的提示，请重新读取文档，核对内容后再试。Markdown 文件头仅支持 YAML，开头可用 `---`、`---yaml` 或 `---yml`。

## 文档模板

新建和移动文档（含决策记录）时，请使用可见目录，例如 `guides/v1.1`。以点号开头的子目录不会被索引，写入会被拒绝。已有隐藏文件保留原样，项目根目录 `.backlog` 和标题 `.NET` 仍可使用。

新建文档时，编辑器按界面语言填入对应提纲。切换类型时，未编辑的模板会随之切换，已经填写的正文会保留。清空正文后可直接保存空白文档。

| 文档类型 | 模板小节 |
| --- | --- |
| README（`readme`） | 项目概述、安装、快速开始、配置、使用示例 |
| 指南（`guide`） | 目标、前置条件、操作步骤、验证结果、常见问题与排查 |
| 规范（`specification`） | 适用范围、需求、约束条件、验收标准、待确认问题 |
| 普通文档（`other`，默认） | 摘要、详细内容、参考资料 |
| 决策记录（`decision`） | 背景、备选方案、最终决策、决策理由、影响与代价、关联任务 |

命令行运行 `backlog doc create "安装指南" --type guide` 可创建英文提纲。传入 `--content` 可指定正文，传入 `--content ""` 可创建空白文档。MCP 和 HTTP 创建接口的 `content` 字段遵循相同规则。

`backlog doc update doc-1 --clear-content` 清空已有正文，不能同时指定 `--content`。省略正文可单独修改元数据。文档详情与决策演进都显示引用任务，依次优先标记来源问题、显式引用或正文提及。同一任务只显示一次。代码块、行内代码、现有链接和文件路径中的编号不计入正文提及。

## 决策记录

单个任务的取舍可写入实施笔记。跨任务的长期约定可从侧栏「决策」进入，点击「新建决策」套用模板。也可在「文档」中选择「决策记录」。两个入口读写同一份 Markdown 文档。

决策默认处于「提议中」，可编辑为「已接受」「已拒绝」或「已取代」。状态显示在文档侧栏和详情页。决策使用普通的 `doc-…` 编号，和其他文档一样支持搜索、任务引用和归档。

```bash
backlog doc create "技术选型" --type decision --path decisions
backlog doc update doc-1 --status accepted
```

第二条命令中的 `doc-1` 请替换为创建时返回的编号。将决策改回其他文档类型会移除决策状态，保留正文。

若 `doc-3` 取代 `doc-1`，可在旧决策中将状态改为「已取代」并选择新版文档，或运行 `backlog doc update doc-1 --superseded-by doc-3`。旧文档记录 `superseded_by: doc-3` 并保留原文，详情页可在两份决策间跳转。替代文档须为其他未归档决策，不能形成循环。

运行 `backlog doc update doc-1 --superseded-by ""` 可解除链接并保留「已取代」状态。改为其他状态或文档类型也会移除该链接。若新版决策被永久删除，旧决策会保留原编号。只要决策的替代关系或本地任务、草稿的 `references` 仍明确引用该文档编号，系统就不会将它分配给新文档。归档记录同样保留引用。

### 审阅和追踪决策

在「决策」页按状态筛选，或搜索编号、标题、正文、标签和来源任务。可直接接受、拒绝提议，或指定取代它的决策。「决策演进」展示前后版本和所选决策的关联任务。只有替代链末尾的决策已接受且未归档时，才会标为当前决策。取代旧决策不会自动接受新提议。

在任务详情中展开「已回答」，选择「将回答转为决策」，核对标题和决策内容后点击「创建待审决策」。系统会保留原问答，记录来源任务和问题编号。重复操作会返回同一份决策，包括已归档的记录。新建或编辑任务时，也可以用「关联决策」引用已有决策。

```bash
backlog decision list --status accepted --search "UTC" --json
backlog decision create "导出时间使用 UTC"
backlog decision view doc-2
backlog decision accept doc-2
backlog decision supersede doc-1 --by doc-2
backlog decision history doc-1
backlog task promote-answer TASK-1 2 --title "导出文件采用 UTF-8"
backlog task edit TASK-1 --add-ref doc-2
```

请用项目中的实际任务编号、问题序号和文档编号替换示例值。拒绝提议可用 `backlog decision reject doc-2`。

### 旧决策记录迁移

升级不会自动改写其他项目的旧决策文件。迁移时，使用 `doc create` 复制完整正文，并在正文中保留原 ID、日期和状态；将任务中的旧 ID、文件路径及 `/decisions/…` 链接更新为新文档引用。原记录已归档的，使用 `doc archive <新文档 ID>` 保持归档状态。核对内容与引用后，再处理旧文件。`decision` 前缀继续保留，避免旧 ID 被复用为任务。

完整步骤见 [CLI 迁移说明](CLI-INSTRUCTIONS.md#migrating-legacy-decision-records)。里程碑仍支持创建、分配、筛选、看板分组和归档。

## 发布中断恢复

仅当六个平台包已发布且启动包发布中断时，从 GitHub Actions 的 `main` 分支手动运行 `release.yml`。将最新正式 Release 的标签（如 `v1.2.3`）填入 `resume_launcher_for`，将该标签对应的完整准备提交 SHA 填入 `prepared_commit`。工作流核对标签、源码版本、六个包的版本和 `gitHead`，并检查三种系统的安装结果。只有 npm 明确返回该版本不存在才发布启动包。相同来源的已有版本会跳过发布，来源不明或不一致时停止。续发流程不重建平台包、不改标签、不创建 Release。

## 使用方法

### 从源码构建 CLI

准备 Git、Bun 1.4.4 和 Node.js 26.12.1 或更高版本。以下步骤构建的是本仓库的 EasyBacklog，生成的命令名为 `backlog`。[开发环境说明](DEVELOPMENT.md)

```sh
git clone https://github.com/DaSH233/EasyBacklog.git
cd EasyBacklog
bun install --frozen-lockfile
bun run build
```

将生成的 `dist` 目录加入终端的 `PATH`，然后运行 `backlog --version`。Windows 的可执行文件是 `dist/backlog.exe`，macOS 和 Linux 上是 `dist/backlog`。如果只想查看本源码仓库的任务，可直接在仓库根目录运行 `bun run cli task list --plain`。

### 在独立目录创建第一条任务

在源码仓库之外新建一个空目录，进入该目录后依次执行：

```sh
backlog init "我的第一个项目" --defaults --no-git
backlog task create "整理安装步骤" --ac "新成员可以按文档启动看板" --plain
backlog task view TASK-1 --plain
```

第一条命令会创建本地 `backlog/` 目录；`--no-git` 适合独立试用。在空项目中，第二条命令会输出分配的 ID `TASK-1` 和任务文件路径。第三条命令按 ID 显示标题、状态及验收标准。在已有项目中，请使用创建命令实际返回的 ID。

### 查看和管理看板

在刚才的项目目录运行 `backlog browser`，打开输出的本地地址即可查看或编辑任务，按 Ctrl+C 停止服务。使用终端看板可运行 `backlog board`。

日常使用看板请运行构建后的 CLI：Windows 为 `./dist/backlog.exe browser`，macOS/Linux 为 `./dist/backlog browser`（在本仓库根目录执行）。构建产物会按需加载详情编辑器等前端资源；`bun run cli browser` 用于源码开发，目前仍会生成较大的单个 JavaScript 文件。

<a id="-configuration"></a>

### 配置项目和 AI 协作

运行 `backlog config` 打开项目配置向导，或用 `backlog config get automaticTaskManagement` 查看当前项目的自动任务管理设置。[配置参考](ADVANCED-CONFIG.md)

保存项目配置时会保留 YAML 注释和自定义字段。浏览器只接受本机同源请求，设置页无法修改会运行命令的配置项。可在终端运行 `backlog config set defaultEditor "code --wait"` 指定默认编辑器。

使用 Codex 时，可将仓库中的整个 [EasyBacklog Skill 目录](skills/easybacklog) 复制到目标项目的 `.agents/skills/easybacklog`，在新会话中输入 `$easybacklog`。目标项目需已初始化，并能在其目录运行上面构建的 `backlog` 命令。
