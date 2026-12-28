# Obsidian 社区目录提交材料

以下材料与根目录 manifest 一致。正式发行与审核状态，以 GitHub Release 和社区目录页面为准。

| 字段 | 内容 |
| --- | --- |
| Name | Marimo Native |
| ID | marimo-native |
| Author | Kains |
| Repository | kains2866/obsidian-marimo |
| Version | 0.1.2 |
| Minimum app version | 1.13.0 |
| Desktop only | true |
| License | MIT |
| Description | Edit marimo notebooks in native CodeMirror cells and embed live Python sliders, charts and tables in Markdown notes. Run calculations locally. |

已收录在 [Obsidian 社区插件目录](https://obsidian.md/plugins?id=marimo-native)。更新版本时沿用 `marimo-native`，保留现有用户的安装路径和设置。

## English overview

Move a slider in a Markdown note and watch the chart beside your explanation update. The note shares a local marimo kernel with the original Python notebook. You can close the editor and keep exploring the results in the note.

Edit standard `.py` notebooks in CodeMirror, inspect variables in the Obsidian sidebar and follow backlinks to notes that use a calculation. Obsidian renders the workspace directly, without an embedded browser. Export a chart as a PNG when readers need a fixed result they can view without Python.

The plugin requires a separately installed Python 3.12 environment with marimo 0.25.2. New installations open files without executing notebook code until the user connects. Supported widgets, tables, images and charts render in the native view; unsupported features can be opened explicitly in the official browser editor.

AI features are optional and use a user-configured OpenAI-compatible endpoint. See the README for data transmission, plaintext API-key storage, local recovery files and execution permissions. This independent project is not affiliated with or endorsed by marimo or Obsidian.

## 展示截图与英文图注

1. [Notebook 与 Markdown 分屏](images/notebook-and-note.png) — Change the target in a Markdown review and see the same calculation update in the Python notebook.
2. [深色主题与变量侧栏](images/cell-and-variables.png) — Inspect live values in the Obsidian sidebar and jump to the cell that defines them.
3. [单元格菜单](images/cell-actions.png) — Copy a live cell reference for exploration or a snapshot for a report.

截图使用[示例源码](examples/coffee.py)和[复盘笔记](examples/June%20sales%20review.md)。两份文件都放在仓库根目录。浅色分屏展示 2,300 元目标，深色侧栏展示 2,000 元目标。

## 提交前人工确认

- 正式 Release 的 tag、manifest、源码版本一致，包含三个独立插件文件。
- 英文 README 首先显示，中文文档可切换；安装步骤能在新环境复现。
- 本地执行、AI 联网、仓库外草稿、密钥存储与固定运行时限制均已披露。
- 原生支持范围与未验证的平台表述准确；不使用“唯一”“全面兼容”等未证实的宣传。
- 开发者账户发起实际提交；首次发布与提交流程由维护者另行授权。
