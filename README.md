# EasyBacklog

## 项目概述

EasyBacklog 是一款本地任务管理工具。任务、草稿、文档和里程碑都保存在项目里的 Markdown 文件中。你可以在命令行创建任务，在浏览器里回答问题，再从终端看板更新进度。三个界面读写同一份记录，离线也能使用。团队可以把这些文件和代码一起提交到 Git。

项目基于 Alex Gavrilescu 发起的 [Backlog.md](https://github.com/MrLesk/Backlog.md)，沿用上游的任务格式、`backlog` 命令和 [MIT 许可证](LICENSE)。在 Backlog.md v1.55.3 基础上，EasyBacklog 重点改进了以下工作流程。

| 你想做什么 | 从哪里开始 |
| --- | --- |
| 找出今天能做的任务 | 打开项目首页，查看待回答的问题、可开工的任务，以及完成后能直接解除其他任务阻塞的工作。 |
| 弄清一项约定的来历 | 在任务中提问，把回答转为待审决策。日后更改约定时，可以沿替代关系追溯原始问答。 |
| 查找项目资料 | 在「文档」中按类型浏览，按标题、正文或标签搜索，查看哪些任务引用了这份文档。 |
| 找回归档记录 | 在「归档」中按类别查找和恢复记录。永久删除前可核对受影响的依赖与引用。 |
| 与 AI 协作 | 由项目决定是否允许 AI 自动创建和更新任务，默认关闭。 |

## 安装

从源码构建需要 Git、Bun 1.4.4 和 Node.js 26.12.1 或更高版本。详见[开发环境说明](DEVELOPMENT.md)。

```sh
git clone https://github.com/DaSH233/EasyBacklog.git
cd EasyBacklog
bun install --frozen-lockfile
bun run build
```

将构建出的 `dist` 目录加入 `PATH`。以下命令在 EasyBacklog 仓库根目录运行，对当前终端会话生效。

| 终端 | 命令 |
| --- | --- |
| Windows PowerShell | `$env:Path = "$PWD\dist;$env:Path"` |
| macOS / Linux（Bash、Zsh） | `export PATH="$PWD/dist:$PATH"` |

运行 `backlog --version` 确认安装。若已安装上游工具，两个项目的命令都叫 `backlog`。用 PowerShell 的 `Get-Command backlog` 或 Bash、Zsh 的 `command -v backlog` 确认路径指向刚构建的程序。

## 快速开始

在 EasyBacklog 源码仓库外新建一个空目录，进入该目录。下面的示例会创建一个本地项目，跳过 Git 和 AI 集成。

```sh
backlog init "报表服务" --defaults --no-git --integration-mode none
backlog task create "导出 CSV 报表" --ac "导出的时间包含时区" --dod "导出测试通过" --plain
backlog task view TASK-1 --plain
```

你会在 `backlog/tasks/` 下看到一份 Markdown 文件。终端中应显示任务 `TASK-1`、初始状态 `To Do`，以及两条待勾选的清单项。已有项目请使用命令实际返回的编号。

运行 `backlog browser` 打开本地项目首页，点击「看板」即可找到这条任务。按 Ctrl+C 停止服务。喜欢在终端操作也可以直接运行 `backlog board`。

<a id="-configuration"></a>

## 配置

在自己的项目根目录运行 `backlog init`，按提示选择数据目录、配置文件位置和 AI 集成方式。已初始化的项目可用 `backlog config` 打开配置向导。

| 设置 | 操作 |
| --- | --- |
| 界面语言 | 在网页「设置」中选择简体中文或 English。任务正文和自定义状态保留原文。 |
| 默认编辑器 | 使用 VS Code 时，运行 `backlog config set defaultEditor "code --wait"`。 |
| 网页端口 | 默认使用本机地址 `127.0.0.1:6420`。临时换端口可运行 `backlog browser --port 8080`。 |
| AI 自动管理任务 | 运行 `backlog config get automaticTaskManagement` 查看。关闭时仍可明确要求 AI 操作指定任务。 |

使用 Codex 时，将整个 [EasyBacklog Skill 目录](skills/easybacklog) 复制到目标项目的 `.agents/skills/easybacklog`。确认能在该项目中运行 `backlog`，然后在新会话中输入 `$easybacklog` 打开或复用看板。

更多选项见[配置参考](ADVANCED-CONFIG.md)、[智能体指令](CLI-INSTRUCTIONS.md#agent-instructions)和[可选的 MCP 集成](src/mcp/README.md)。

## 使用示例

以下命令沿用「报表服务」项目，按顺序演示如何把一个待确认的问题变成可追溯的项目约定。

### 1. 开工并确认需求

```sh
backlog task list --ready --plain
backlog task edit TASK-1 -s "In Progress"
backlog task ask TASK-1 "报表时间用哪个时区？" --author "@kai"
backlog task list --needs-feedback --plain
backlog task answer TASK-1 1 "统一使用 UTC。" --author "@lin"
```

`--ready` 只列出位于工作流首个状态、编号唯一且依赖均已完成的任务。问题按任务独立编号，回答命令中的 `1` 指第一个问题。回答前，可以在网页首页的「待回答」中找到这条任务。问答保存在原任务中，不会改变任务状态。

### 2. 将回答转为决策，补充使用指南

```sh
backlog task promote-answer TASK-1 1 --title "报表时间统一使用 UTC"
backlog decision accept decision-1
backlog task edit TASK-1 --add-decision decision-1
backlog decision history decision-1
backlog doc create "报表导出指南" --type guide
```

第一条命令生成待审决策 `decision-1`，保留来源任务和问题编号。确认团队同意后再执行 `accept`。运行 `history` 可以看到当前生效的决策和来源问题 `TASK-1 Q1`。

在任务详情中点「添加文档」或「添加决策」，按标题、编号或标签搜索。点击标题可直接查看文档或决策，已归档的文档仍可只读查看。项目文件在本地编辑器中打开，外部网址在新标签页打开。

```bash
backlog task edit TASK-1 --add-doc doc-1 --add-doc docs/api.md --add-doc https://example.org/spec
```

任务的 `decisions` 列表用 `decision-1` 这类编号关联决策。`documentation` 用 `doc-1` 这类编号关联项目文档，用项目相对路径关联文件，用 HTTP(S) 网址关联外部资料。议题、PR 等普通引用仍放在 `references`。

旧版编号、可唯一匹配的文档路径和 `references` 中的文档编号可直接读取。要整理单条任务或草稿，先运行 `backlog task normalize-docs TASK-1 --preview --json`，核对 `before` 和 `after`，再用返回的 `revision` 执行 `backlog task normalize-docs TASK-1 --expected-impact <revision>`。预览不会写入，记录或转换结果发生变化后需要重新预览。

在「决策」页新建记录，可以分别填写背景、决策、影响和备选方案。每条决策都保存在 `backlog/decisions/` 下的独立 Markdown 文件里。文档仍有 README、指南、规范和普通文档模板。

### 3. 安排版本并完成验收

```sh
backlog milestone add "首个版本"
backlog task edit TASK-1 --milestone "首个版本"
backlog board --milestones
```

在终端看板中按 `m` 开始移动，用 `[` 和 `]` 切换里程碑，按 Enter 确认或 Esc 取消。里程碑重名时，用 `backlog milestone list --plain` 查找编号，再按编号分配。

回到命令行，模拟验收通过后的操作。下面的命令勾选第 1 条验收标准（`--check-ac`）和第 1 条完成条件（`--check-dod`），并将任务移到 `Done`。实际项目中，请先检查导出结果并运行测试。

```sh
backlog task edit TASK-1 --check-ac 1 --check-dod 1 -s Done
backlog task view TASK-1 --plain
```

此时任务应显示为 `Done`。在任务详情中可以查到原始问答、决策链接，以及状态和清单的变更历史。

### 4. 查看当前进度和近期活动

```sh
backlog overview --plain
backlog statistics --days 30 --plain
```

概览显示当前可开工、受阻和待处理的事项。待处理总数包含有未答问题的任务、待审决策和活动草稿。同一任务有多个未答问题也只计一次。

统计按 UTC 计算期间内的完成事件。示例项目应显示新增 1 条、完成 1 条。任务重新打开后再次完成，在同一期间内只计一次。没有可靠完成日期的旧任务保留在已完成总数中，不计入平均完成耗时。

### 更多操作

<details>
<summary>更新决策与迁移旧记录</summary>

如果新的决策 `decision-3` 取代了 `decision-1`，运行 `backlog decision supersede decision-1 --with decision-3`。旧决策保留原文，替代关系不会自动批准新提议。只有替代链末尾的决策已接受且未归档时，才会标为当前决策。

升级时不会自动改写数据。原有的独立决策可直接读取。旧版决策文档仍可通过 `doc-N` 和原网址打开。运行 `backlog decision migrate --preview --json` 查看编号映射和受影响的任务、草稿。确认后按[迁移步骤](CLI-INSTRUCTIONS.md#migrating-legacy-decision-records)应用，归档状态和旧链接会保留。

</details>

<details>
<summary>转换草稿、清理归档与处理编辑冲突</summary>

以下示例只预览影响。请换成项目中实际存在的草稿、活动任务或已归档任务编号。

```sh
backlog draft promote DRAFT-1 --preview --json
backlog task demote TASK-2 --preview --json
backlog task delete TASK-3 --preview --json
```

确认后，去掉 `--preview`，用 `--expected-impact` 传入预览返回的 `revision`。关联发生变化时，操作会停止。草稿转正会更新精确引用，保留正文、路径和网址。任务转为草稿时移除的依赖，之后转正也不会自动恢复。

普通归档保留里程碑关联。永久删除里程碑会清除明确关联的字段，遇到重名歧义时停止。批量归档会跳过已经重开的任务。

网页提示文件有新版本时，先复制需要保留的输入，再刷新并核对差异。编辑期间若切换 Git 分支，请在目标分支重新读取记录。

</details>

<details>
<summary>维护者如何验证构建和预演发布</summary>

推送到 `main` 或提交拉取请求会触发 [CI](https://github.com/DaSH233/EasyBacklog/actions/workflows/ci.yml)。也可在 Actions 中手动运行。六个构建任务分别在 Windows、macOS 和 Linux 的 x64 与 ARM64 环境中运行编译后的程序。

在 [GitHub Release](https://github.com/DaSH233/EasyBacklog/actions/workflows/release.yml) 中选择 `main`，填写 `v1.0.0` 这样的新版本号，保持正式发布选项未勾选。成功后下载运行记录中的 `github-release-preview`，其中包含六个可执行文件、中文更新说明 `RELEASE_NOTES.md` 和校验清单 `SHA256SUMS`。预演不会创建标签或 Release。

解压后在 Linux 运行 `sha256sum -c SHA256SUMS`，在 macOS 运行 `shasum -a 256 -c SHA256SUMS`。Windows 用户可运行 `Get-FileHash .\backlog-windows-x64.exe -Algorithm SHA256`，与清单中同名文件的值比对。正式发布步骤见[开发说明](DEVELOPMENT.md#release)。当前流程仅面向 GitHub，不发布 npm 包。

</details>

完整命令见 [CLI 参考](CLI-INSTRUCTIONS.md)，也可运行 `backlog --help` 或 `backlog task edit --help` 查看选项。
