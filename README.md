# EasyBacklog

EasyBacklog 是一款离线可用的任务管理工具。浏览器看板、终端和 AI 助手共用项目里的 Markdown 文件，任务、文档和决策都可以随代码一起提交到 Git。

## 快速开始

1. 从 [GitHub Releases](https://github.com/DaSH233/EasyBacklog/releases/latest) 下载对应系统和架构的程序。Windows 用户将文件重命名为 `backlog.exe`，macOS（`darwin`）和 Linux 用户重命名为 `backlog`，再运行 `chmod +x backlog`。
2. 把程序所在目录加入 `PATH`，打开新终端，运行 `backlog --version` 确认安装成功。
3. 在一个空目录中运行以下命令，创建示例项目和第一条任务。

```sh
backlog init "报表服务" --defaults --no-git --integration-mode none
backlog task create "导出 CSV 报表" --ac "导出的时间包含时区" --plain
backlog task view TASK-1 --plain
backlog browser
```

浏览器会打开本地项目首页。点击「看板」，就能在 `To Do` 列看到「导出 CSV 报表」。这条任务也保存在 `backlog/tasks/` 目录下。若界面为英文，可在 **Settings → Language** 切换为简体中文。用完后，在终端按 `Ctrl+C` 停止网页服务。

## 使用指南

### 把任务中的回答转为项目决策

1. 打开「导出 CSV 报表」，在「任务问答」中提问「报表时间用哪个时区？」。项目首页的「待回答」会列出这条任务。
2. 回答「统一使用 UTC」，展开「已回答」，点击「将回答转为决策」。
3. 将标题改为「报表时间统一使用 UTC」，核对内容后点击「创建待审决策」。

这条决策会保留来源任务和问题编号。以后团队想了解时区约定的来历，可以从决策追溯到原始问答。

<a id="-configuration"></a>

### 在自己的项目中使用

进入项目根目录，运行 `backlog init`，按提示选择数据目录和 AI 集成方式。之后用 `backlog browser` 打开网页，或用 `backlog board` 打开终端看板。需要调整设置时，运行 `backlog config`。

[命令参考](./CLI-INSTRUCTIONS.md) · [配置说明](./ADVANCED-CONFIG.md) · [EasyBacklog Skill](./skills/easybacklog) · [源码构建](./DEVELOPMENT.md#standalone-builds)

## 项目来源

EasyBacklog 基于 Alex Gavrilescu 发起的 [Backlog.md](https://github.com/MrLesk/Backlog.md) v1.55.3，沿用其任务格式和 `backlog` 命令。EasyBacklog 增加了简体中文界面、任务问答和决策追溯，项目首页也会列出可以开始的任务和需要回答的问题。

## 许可证

[MIT](./LICENSE)
