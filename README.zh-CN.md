# Marimo Native

**在 Obsidian 里写 Python，把能操作的滑块、图表和表格放进你写结论的那篇笔记。**

[在 Obsidian 中安装](https://obsidian.md/plugins?id=marimo-native) · [配置环境](#安装) · [试试咖啡店示例](#试试咖啡店示例) · [English](README.md)

![Obsidian 真实分屏。左侧是 marimo 单元格，右侧是 Markdown 营业复盘。两边的日目标都是 2,300 元，达标天数都是 10 天。](docs/images/notebook-and-note.png)

*在右侧复盘笔记中拖动滑块，左侧 Notebook 的数字和图表随之更新。两个窗格共用一个本地 marimo 内核。*

## 界面和计算分别在哪里运行？

**界面由 Obsidian 原生呈现。** 每个单元格都用 CodeMirror 编辑。Markdown 预览、双向链接和变量侧栏都在 Obsidian 工作区里。插件直接在页面上创建控件、绘制已适配的图表，Notebook 视图不使用 iframe 或 WebView。

**计算交给本机的 marimo。** 改动一个值，内核会找出依赖它的单元格并重算结果。源码仍是标准的 marimo `.py` 文件。关闭源码标签页后，也可以继续在已连接的 Markdown 笔记里做实验。

## 试试咖啡店示例

[配置环境](#安装)后，在同一个 Python 环境中安装 `altair`。将 [coffee.py](docs/examples/coffee.py) 和 [June sales review.md](docs/examples/June%20sales%20review.md) 的原始文件保存到**仓库根目录**，保留文件名。示例笔记按 `coffee.py` 这个路径查找源码。

1. 先查看 `coffee.py` 的代码，再用阅读视图打开 **June sales review**。单独阅读这篇笔记不会启动 Python。
2. 确认代码可信后，点击「启用交互」，把日营业额目标从 **2,000 元**调到 **2,300 元**。
3. 图上的虚线升高，达标天数从 **17 天**降到 **10 天**，利润仍为 **20,117 元**。同一批模拟销量和成本，换个考核标准，就有 7 天从达标变成了未达标。

点击「停止交互」可以断开这篇笔记。最后一篇已连接的笔记或编辑器断开后，内核随之退出。还可以试试[更多控件和图表](docs/examples/marimo-showcase.py)。

## 把一个单元格用在自己的笔记里

<img align="right" width="210" src="docs/images/cell-actions.png" alt="单元格菜单中可以复制交互引用，也可以保存快照并复制嵌入链接">

**做实验时，保留交互。** 选中一个单元格，在「单元格设置」中选择「复制单元格交互引用」，把整个片段粘贴到笔记里。对输入控件和想展示的结果分别操作一次。同一份 Notebook 的引用共用一个「启用交互」按钮。点击来源标签可以跳回对应单元格。

**写报告时，固定结果。** 选择「保存快照并复制嵌入链接」，再粘贴 `![[…]]`。文本和控制台输出会保存成 Markdown 代码块，支持的图表导出为 PNG，独立位图保留原格式。即使关闭 Python、禁用插件，读者也能看到这些附件。附件会随仓库同步。

<br clear="right">

**整理项目时，建立配套笔记。** 选择「打开配套笔记」，插件会在 `实验.py` 旁创建 `实验.py.md`。你可以编辑属性和标签，沿着 Markdown 单元格里的 Wiki 链接查阅资料，也可以通过「查看 Notebook 反向链接」找到引用这个模型的笔记。再次打开会保留已有内容。

编辑 Notebook 会断开交互引用。插件会跟踪在编辑器内保存的修改和在仓库中观察到的文件改名。无法匹配时，打开源码并点击「重选单元格」。离线阅读时，若源码已变化，缓存结果旁会有提示。

## 在原生编辑器里追踪计算过程

![深色模式下选中计算销量和利润的 Python 单元格，右侧变量面板显示达标天数和利润。](docs/images/cell-and-variables.png)

*回到每天 2,000 元的目标，右侧变量面板显示 `hits = 17`、`profit = 20117`。点击变量可定位到定义它的单元格。*

| 想做什么 | 操作入口 |
| --- | --- |
| 运行和导航 | `Mod+Enter` 运行当前格，`Shift+Enter` 运行并前进，`Mod+Alt+↑/↓` 切换单元格。macOS 上的 `Mod` 是 Command，其他桌面系统是 Ctrl。 |
| 看懂计算过程 | `Shift+Tab` 查看函数文档。打开「Notebook 工作台 → 依赖图」追踪变量来源，或在「数据」中通过临时单元格预览最多 100 行。 |
| 批量修改和恢复 | 在「批量编辑」中移动、复制多格代码。在「版本」中比较检查点，先恢复为草稿，检查后再保存。 |
| 检查 Python 环境 | 在「环境」中检查可信解释器并指定下次连接使用的环境。静态检查可能漏掉动态导入。 |
| 选用 AI | 在「AI」中检查笔记摘录、代码和变量预览，再发送给配置的服务商。返回的 Python 可以插入为草稿。 |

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

在插件设置中填写上述环境的 **Python 可执行文件路径**。要运行[咖啡店示例](#试试咖啡店示例)，请用这个解释器执行 `python -m pip install altair`。查看源码、确认可信后，在 Notebook 中选择「连接并运行」，或在笔记里点击「启用交互」。

可在设置中关闭 Python 文件关联。其他插件占用 `.py` 时，可使用文件右键菜单或命令面板打开原生 marimo 视图。“打开文件自动连接”新安装默认关闭；此前明确开启的设置会保留。

## 隐私与执行范围

- 自动快照、引用映射和每份 Notebook 最近 30 个检查点以**明文**保存在 `~/.local/state/obsidian-marimo/library/`，不随仓库同步。它们可能含有代码和敏感结果。分享手动导出的附件前请检查内容。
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

[文档索引](docs/README.md) · [发行版本](https://github.com/kains2866/obsidian-marimo/releases) · [贡献指南](CONTRIBUTING.md) · [安全说明](SECURITY.md) · [发行流程](docs/RELEASING.md) · [第三方许可](THIRD_PARTY_NOTICES.md)

## 许可与致谢

插件源码采用 [MIT](LICENSE)。本项目独立开发，并非 marimo 或 Obsidian 官方产品。[marimo](https://github.com/marimo-team/marimo) 是单独安装、采用 Apache-2.0 许可的运行时。打包的第三方库保留其原许可，见[第三方声明](THIRD_PARTY_NOTICES.md)。
