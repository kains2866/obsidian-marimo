# Marimo Native

**Edit Python cells in Obsidian. Put a working slider, chart or table in the note where you explain the result.**

[Install in Obsidian](https://obsidian.md/plugins?id=marimo-native) · [Setup](#installation) · [Try the coffee shop example](#try-the-coffee-shop-example) · [简体中文](README.zh-CN.md)

![Obsidian split view with a marimo notebook on the left and a Markdown sales review on the right. Both show a ¥2,300 target and 10 days on target.](docs/images/notebook-and-note.png)

*Move the slider in the sales review on the right. The notebook on the left updates too. Both panes share one local marimo kernel.*

## What runs where?

**Obsidian draws the interface.** CodeMirror edits each cell. Obsidian renders Markdown previews, handles links and hosts the variable sidebar. The plugin builds controls and renders supported charts directly in the workspace. The notebook view uses no iframe or WebView.

**marimo runs the Python.** Your local kernel tracks which cells depend on a changed value and recomputes their outputs. The notebook stays a standard marimo `.py` file. You can close its editor and keep experimenting in a connected Markdown note.

## Try the coffee shop example

After [setup](#installation), install `altair` in the same Python environment. Save the raw contents of [coffee.py](docs/examples/coffee.py) and [June sales review.md](docs/examples/June%20sales%20review.md) at the **root of your vault**. The example note references `coffee.py` by that exact path.

1. Review `coffee.py`. Open **June sales review** in Reading view. Reading the note alone starts no Python process.
2. Choose **Enable interaction** if you trust the notebook. Raise the daily sales target from **¥2,000** to **¥2,300**.
3. Watch the dashed line rise. **17 days** met the original target and **10 days** meet the new one. Profit stays at **¥20,117**. Changing a target changes how you count successes, while the simulated sales and costs stay fixed.

Choose **Stop interaction** to disconnect the note. The kernel shuts down when the last connected note or editor disconnects. [Explore more widgets and plots](docs/examples/marimo-showcase.py).

## Bring one cell into your own notes

<img align="right" width="210" src="docs/images/cell-actions.png" alt="Cell settings menu with Copy interactive cell reference and Save snapshot and copy embed">

**For a live experiment**, select a cell and choose **Cell settings → Copy interactive cell reference**. Paste the entire snippet into a note. Repeat for the input and the outputs you want to show. One **Enable interaction** button connects the blocks from that notebook. Click the source label to jump back to the cell.

**For a report**, choose **Save snapshot and copy embed** and paste the `![[…]]` link. Text and console output become fenced text in a Markdown file. Supported charts become PNGs and standalone raster images retain their format. These attachments stay readable with Python stopped and the plugin disabled. They can sync with your vault.

<br clear="right">

**For a project**, choose **Open companion note** to create `lab.py.md` next to `lab.py`. Add properties and tags, follow Wiki links from Markdown cells and use **Show notebook backlinks** to find notes that cite the model. Reopening preserves your edits.

Editing a notebook disconnects live references. The plugin tracks supported edits saved in the editor and renames observed in the vault. If a cell can no longer be identified, open the source and choose **Relink cell**. Local cached results carry a warning when the source has changed.

## Work in the native editor

![Dark Obsidian theme with the sales calculation selected, the target at ¥2,000 and the Variables sidebar showing hits and profit.](docs/images/cell-and-variables.png)

*At the original target, the Variables sidebar shows `hits = 17` and `profit = 20117`. Select a variable to jump to its defining cell.*

| Task | Where to start |
| --- | --- |
| Run or navigate | `Mod+Enter` runs a cell. `Shift+Enter` runs it and advances. `Mod+Alt+↑/↓` moves between cells. `Mod` is Command on macOS and Ctrl elsewhere. |
| Understand a calculation | Use `Shift+Tab` for function help. Open **Notebook tools → Graph** to follow dependencies or **Data** to inspect a sample of up to 100 rows through a temporary cell. |
| Revise a notebook | Move or copy selected cells in **Batch**. Compare checkpoints in **History** and restore a draft before saving. |
| Check dependencies | Use **Python** to check a trusted interpreter and select it for the next connection. Static checks can miss dynamic imports. |
| Ask an optional AI provider | Review a note excerpt, code and variable previews in **AI** before sending. Insert a Python reply as a draft. |

## Installation

Requirements: **Obsidian desktop 1.13.0+**, **Python 3.12**, and exactly **marimo 0.25.2**. Local GUI verification uses macOS and Obsidian 1.14.5. Windows and Linux GUI behavior has not been verified on real devices.

### 1. Prepare Python yourself

Use a dedicated virtual environment. Ruff 0.17.3 supplies the Format action; other notebook execution does not require Ruff. The plugin does not install or upgrade Python packages automatically.

macOS / Linux:

```sh
python3.12 -m venv ~/.venvs/obsidian-marimo
~/.venvs/obsidian-marimo/bin/python -m pip install marimo==0.25.2 ruff==0.17.3
```

Windows PowerShell:

```powershell
py -3.12 -m venv "$env:USERPROFILE\.venvs\obsidian-marimo"
& "$env:USERPROFILE\.venvs\obsidian-marimo\Scripts\python.exe" -m pip install marimo==0.25.2 ruff==0.17.3
```

Packages used by your notebook, such as pandas or Altair, must be installed in the same environment. Other marimo versions are rejected because the plugin uses a version-specific protocol adapter.

### 2. Install the plugin files

In **Settings → Community plugins → Browse**, search for **Marimo Native**, install it and enable it. Existing users can select **Check for updates** in Community plugins.

For manual installation, copy `main.js`, `manifest.json` and `styles.css` from the same GitHub release into `<vault>/.obsidian/plugins/marimo-native/`. To build from source, run the following commands.

```sh
npm ci
npm run build
```

Copy those same three files from `dist/` into the plugin folder. Node.js **24+** is needed to build and test the source, but not to use an installed plugin.

### 3. Select Python and open a notebook

In Marimo Native settings, enter the path to the environment's **Python executable**. To try the [coffee shop example](#try-the-coffee-shop-example), run `python -m pip install altair` with that interpreter. Review the source before choosing **Connect and run** in the notebook or **Enable interaction** in the note.

Python file association can be disabled in settings. If another plugin owns `.py`, use the file context menu or command palette to open the native marimo view. **Auto-connect on open** is off for new installations; a previously saved explicit opt-in is preserved.

## Privacy and execution

- Automatic snapshots, reference mappings and up to 30 checkpoints per notebook are stored **unencrypted** under `~/.local/state/obsidian-marimo/library/`, outside vault sync. They can contain code and sensitive results. Review manual exports before sharing them.
- **Local execution is not a sandbox.** Connecting runs notebook Python with your user permissions. Virtual environments isolate packages, not filesystem or network access. Only run trusted notebooks.
- The adapter launches an authenticated service on loopback, uses your chosen Python executable, and stops the processes it owns when its notebook session closes. The runtime is separately installed and is not included in the plugin bundle.
- Recovery drafts are stored **outside the vault** in `~/.local/state/obsidian-marimo/drafts/<vault-hash>/`. They contain notebook code and are separate from saved `.py` files.
- The plugin adds no telemetry. Python code, external datasets referenced by chart specifications, and the explicitly opened official editor may still make network requests. Bundling chart engines does not make arbitrary notebook content offline.
- **AI is optional.** With an endpoint and model configured, AI actions send notebook code and variable context/value previews to that endpoint. Enabled inline completion may send context as you type. Provider terms and charges apply.
- The AI key is sent as a Bearer credential and saved **in plaintext** in `<vault>/.obsidian/plugins/marimo-native/data.json`. Vault synchronization tools may sync it. Do not publish that file or include keys in diagnostics.

## Current boundaries

- Desktop only; no mobile or browser-only Python runtime.
- Formula rendering follows Obsidian's Markdown preview; arbitrary kernel HTML/LaTeX output may retain formula source.
- Native widgets and charts are implemented individually. JavaScript-backed third-party widgets, specialized data editors, file pickers and some layouts are not fully supported. Use the official editor when needed.
- Static inspection handles supported standard `@app.cell` structures. Unsupported or invalid structures fall back to complete read-only source instead of presenting a partial notebook.
- A timed-out or oversized protocol response can end a session and require reconnection. Notebooks with separate layout files are not supported for saving.
- Properties and tags live in the companion Markdown note. The `.py` file stays standard marimo source. Support for `.py` varies among third-party plugins.

## Development

```sh
npm ci
npm test
npm run typecheck
npm run build
npm run check:release -- --artifacts
```

Use Python 3.12 with `pip install -r requirements-dev.txt`, then run `python -m unittest discover -s tests -p 'test_*.py'`. Tests include real local runtime interactions and execute test fixtures. Host verification is separate from unit/protocol testing.

[Documentation](docs/README.md) · [Releases](https://github.com/kains2866/obsidian-marimo/releases) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Release process](docs/RELEASING.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

## License and acknowledgements

Plugin source is [MIT licensed](LICENSE). This is an independent project, not an official marimo or Obsidian product. [marimo](https://github.com/marimo-team/marimo) is a separately installed, Apache-2.0-licensed runtime. Bundled libraries retain their own licenses; see [third-party notices](THIRD_PARTY_NOTICES.md).
