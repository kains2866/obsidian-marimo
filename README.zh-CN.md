# Marimo Native

[![CI](https://github.com/kains2866/obsidian-marimo/actions/workflows/ci.yml/badge.svg)](https://github.com/kains2866/obsidian-marimo/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Desktop only](https://img.shields.io/badge/Obsidian-Desktop%20only-7c3aed)
![Runtime](https://img.shields.io/badge/marimo-0.25.2-1b806a)

**在 Obsidian 中原生编辑 marimo 笔记本，由本地 Python 环境执行。**

单元格使用 Obsidian 的 DOM、CodeMirror、主题色和侧栏。主要笔记本界面不嵌入网页或 webview；保存后仍是标准 marimo `.py` 文件。

[English](README.md) · [示例笔记本](docs/examples/marimo-showcase.py) · [文档](docs/README.md) · [发行页面](https://github.com/kains2866/obsidian-marimo/releases)

> [Marimo Native 0.1.0](docs/releases/0.1.0.md) 可从 [Obsidian 社区插件目录](https://obsidian.md/plugins?id=marimo-native) 安装。原生界面支持部分 marimo 功能。

## 主要功能

- **原生编辑**：增删、移动、拆分单元格；专用 Markdown 编辑；隐藏代码、禁用单元格及折叠输出。
- **响应式运行**：连接真实的本地 marimo 内核，运行修改过的单元格并重算下游；侧栏查看变量与依赖关系。
- **先查看，再运行**：新安装默认只读预览 `.py`，明确连接后才执行代码。普通 Python 脚本保持只读。
- **交互输出**：滑块、文本框、下拉框、表单、tabs、表格等已适配的 `mo.ui` 控件可写回内核；表格支持搜索、排序、行选择。Dataframe 提供结构预览，并非完整数据编辑器。
- **丰富的结果**：Markdown 编辑预览（含公式）、图片、Plotly 与 Vega/Altair 图表、输入提示和错误。图表库随包构建，不再运行时从 CDN 加载脚本。
- **导航与保存**：标题大纲、依赖视图、代码补全、运行快捷键、标准 marimo 保存与未保存内容的恢复草稿；拒绝静默覆盖外部修改。
- **可选 AI**：自行配置兼容 OpenAI 的端点，可生成／重构单元格、进行笔记本对话，以及使用行内补全。

`Mod+Enter` 运行当前单元格；`Shift+Enter` 运行并转到下一单元格。原生界面尚未覆盖的功能，可通过工具栏明确选择在官方浏览器编辑器中打开。

### 从 Notebook 到知识库

1. 用 `Mod+Alt+↑` 和 `Mod+Alt+↓` 切换单元格。也可以在命令面板使用「上一个单元格」「下一个单元格」，并在快捷键设置中改键。`Mod` 在 macOS 上是 Command，在其他桌面系统上是 Ctrl。
2. 在 Notebook 标题栏或命令面板选择「打开配套笔记」。首次使用会在 `实验.py` 旁创建 `实验.py.md`，写入可编辑的 `marimo` 属性、`marimo` 标签、Markdown 单元格中的 Wiki 链接和可唯一定位的单元格引用。用「查看 Notebook 反向链接」返回引用它的笔记。再次打开会保留已有笔记，不自动重写内容。
3. 要在其他笔记中使用某个单元格，选中它并执行「复制单元格交互引用」，粘贴整个片段。普通 Wiki 链接供 Obsidian 索引，`marimo-native` 代码块提供定位与交互。点击单元格名称可跳回源码。打开 Notebook 时继续遵循自动连接设置。
4. 阅读笔记不会启动内核。确认源码可信后，点击「启用交互」运行本机 Python，同一篇笔记中来自该 Notebook 的已渲染块会一起连接。关闭编辑器后笔记仍能计算。「停止交互」解除这篇笔记的订阅，最后一个使用方退出后回收内核。

复制的引用带本机标识和跨设备匹配用的源码摘要。插件会跟踪编辑器内保存的修改和在仓库中观察到的文件改名。无法匹配时，打开源码后点击「重选单元格」。编辑会解除交互连接。主要输出自动缓存为文本或支持的图片，源码变化时提示过期。快照、别名和每份 Notebook 最近 30 个检查点以明文存在 `~/.local/state/obsidian-marimo/library/`，不随仓库同步。结果可能含隐私信息，分享请使用手动导出。

### Notebook 工作台

从编辑器标题栏或命令面板进入，可比较检查点并恢复到草稿、命名单元格、查找引用、多选移动、复制粘贴代码、查看变量依赖。选择可信 Python 后先检查依赖，下次连接时切换。静态检查可能漏掉动态导入。Shift+Tab 查看签名和文档。数据查看器通过临时单元格抽样，最多显示前 100 行。AI 页签可选取笔记摘录和变量预览，检查问题与代码后点击发送至配置的服务端，返回的 Python 可插入为草稿。

### 在笔记里引用运行结果

运行单元格，打开「单元格设置 → 保存快照并复制嵌入链接」，然后在 Markdown 笔记中粘贴。每次操作会在 `.py` 旁新建一个文件，文件名包含单元格序号和 UTC 时间。Obsidian 可直接显示 `![[文件名]]`，阅读无需插件或 Python。

文本和控制台输出以纯文本代码块写入 `.md`。图表优先导出为 PNG，单独的内嵌位图保留原格式。快照不包含交互功能，不会随重新运行自动更新。结果可能包含敏感数据，并会随仓库同步，请在分享前检查。

## 安装

需要 **Obsidian 桌面版 1.13.0+、Python 3.12、marimo 0.25.2**。本机界面验证环境为 macOS 与 Obsidian 1.14.5；Windows／Linux 界面尚无真实设备验证。

### 1. 自行准备 Python 环境

建议使用独立虚拟环境。格式化操作需要 Ruff 0.17.3；其他 Notebook 执行不依赖 Ruff。插件不会自动安装或升级 Python 依赖。

macOS／Linux：

```sh
python3.12 -m venv ~/.venvs/obsidian-marimo
~/.venvs/obsidian-marimo/bin/python -m pip install marimo==0.25.2 ruff==0.17.3
```

Windows PowerShell：

```powershell
py -3.12 -m venv "$env:USERPROFILE\.venvs\obsidian-marimo"
& "$env:USERPROFILE\.venvs\obsidian-marimo\Scripts\python.exe" -m pip install marimo==0.25.2 ruff==0.17.3
```

Notebook 使用的 pandas、Altair 等包也需装入同一环境。由于插件依赖特定版本的协议适配层，目前会拒绝其他 marimo 版本。

### 2. 放置插件文件

在「设置 → 第三方插件 → 浏览」中搜索 **Marimo Native**，安装并启用。已安装的用户可以在第三方插件设置中点击「检查更新」。

手动安装时，从同一 GitHub 版本下载 `main.js`、`manifest.json`、`styles.css`，放入 `<vault>/.obsidian/plugins/marimo-native/`。也可运行以下命令从源码构建。

```sh
npm ci
npm run build
```

将 `dist/` 下相同的三个文件复制到插件目录即可。构建和测试需 Node.js **24+**；使用已安装插件不需要单独安装 Node.js。

### 3. 配置解释器并打开 Notebook

设置中填写上述环境的 **Python 可执行文件路径**，不是 `marimo` 命令。打开[示例](docs/examples/marimo-showcase.py)，查看代码，确认可信后选择“连接并运行”。

可在设置中关闭 Python 文件关联。其他插件占用 `.py` 时，可使用文件右键菜单或命令面板打开原生 marimo 视图。“打开文件自动连接”新安装默认关闭；此前明确开启的设置会保留。

## 隐私与执行范围

- **本地运行不等于沙箱**。连接时会执行 Notebook 的 Python，拥有当前用户的文件和网络权限。虚拟环境只隔离依赖包，请仅运行可信代码。
- 适配层使用所选 Python，在 loopback 启动带认证的服务；关闭笔记本会话时清理自身启动的进程。marimo 运行时需单独安装，不包含在插件发行文件内。
- 恢复草稿保存在**仓库外**的 `~/.local/state/obsidian-marimo/drafts/<vault-hash>/`，包含未保存的 Notebook 代码，与已保存 `.py` 文件分开。
- 插件不添加遥测。Python 代码、图表规格引用的远程数据，以及明确打开的官方编辑器仍可能联网。图表库本地化不代表任意 Notebook 内容都能离线使用。
- **AI 为可选功能**。配置端点和模型后，AI 操作会将 Notebook 代码、变量上下文及值预览发送到该端点；启用行内补全时，输入过程中可能发送上下文。服务条款和费用由提供商决定。
- AI 密钥通过 Bearer 请求头发送，并**明文保存**于 `<vault>/.obsidian/plugins/marimo-native/data.json`，可能被仓库同步工具同步。请勿公开该文件或在诊断信息中粘贴密钥。

## 当前边界

- 仅限桌面版；不提供手机或纯浏览器 Python 运行时。
- 公式排版依赖 Obsidian 的 Markdown 编辑预览；任意内核 HTML／LaTeX 输出可能保留公式源码。
- 原生控件与图表逐项适配。依赖 JavaScript 的第三方组件、专用数据编辑器、文件选择器及部分布局尚未完整支持，必要时使用官方编辑器。
- 静态解析支持已适配的标准 `@app.cell` 结构；遇到不支持或无效的结构，会显示完整只读源码，不展示残缺的单元格列表。
- 协议响应超时或过大可能结束会话，需要重新连接。不支持保存带有独立布局文件的 Notebook。
- Properties 和标签保存在配套 Markdown 笔记中。`.py` 保持标准 marimo 格式，第三方插件对它的支持各不相同。

## 开发与验证

```sh
npm ci
npm test
npm run typecheck
npm run build
npm run check:release -- --artifacts
```

使用 Python 3.12，先执行 `pip install -r requirements-dev.txt`，再执行 `python -m unittest discover -s tests -p 'test_*.py'`。部分测试会启动真实本地运行时并执行测试用代码；宿主界面验证与单元／协议测试分别记录。

[贡献指南](CONTRIBUTING.md) · [安全说明](SECURITY.md) · [发行流程](docs/RELEASING.md) · [第三方许可](THIRD_PARTY_NOTICES.md)

## 许可与致谢

插件源码采用 [MIT](LICENSE)。本项目独立开发，并非 marimo 或 Obsidian 官方产品。[marimo](https://github.com/marimo-team/marimo) 是单独安装、采用 Apache-2.0 许可的运行时。打包的第三方库保留其原许可，见[第三方声明](THIRD_PARTY_NOTICES.md)。
