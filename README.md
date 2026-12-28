# Marimo Native

[![CI](https://github.com/kains2866/obsidian-marimo/actions/workflows/ci.yml/badge.svg)](https://github.com/kains2866/obsidian-marimo/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Desktop only](https://img.shields.io/badge/Obsidian-Desktop%20only-7c3aed)
![Runtime](https://img.shields.io/badge/marimo-0.25.2-1b806a)

**A native marimo notebook editor inside Obsidian, powered by your local Python environment.**

Edit reactive Python notebooks using Obsidian's DOM, CodeMirror editors, theme colors and side panels. The main notebook view does not embed a website or webview. Files remain standard marimo `.py` notebooks.

[简体中文](README.zh-CN.md) · [Example notebook](docs/examples/marimo-showcase.py) · [Documentation](docs/README.md) · [Releases](https://github.com/kains2866/obsidian-marimo/releases)

> [Marimo Native 0.1.0](docs/releases/0.1.0.md) is available through [Obsidian Community Plugins](https://obsidian.md/plugins?id=marimo-native). Native rendering supports a subset of marimo features.

## What you can do

- **Edit natively:** create, reorder, split and delete cells; edit Markdown cells, hide code, disable cells and collapse outputs.
- **Keep reactive execution:** connect to the real local marimo runtime; rerun edited cells and their downstream dependants. Inspect variables and cell dependencies in side panels.
- **Read before running:** open `.py` files as static, read-only content first. New installations require an explicit connection before notebook code runs. Ordinary Python scripts stay read-only.
- **Use interactive outputs:** sliders, text fields, dropdowns, forms, tabs, tables and other supported `mo.ui` controls write values back to the kernel. Tables support search, sorting and row selection. Dataframe output provides a structural preview, not a full data editor.
- **Work with rich results:** Markdown previews (including formulas), images, Plotly and Vega/Altair charts, input prompts and errors. Chart engines are bundled rather than downloaded as CDN scripts.
- **Navigate and save:** outline headings, cell dependency views, code completion, run shortcuts, standard marimo saves and recovery drafts for unsaved changes. Saving refuses to silently overwrite externally changed files.
- **Optionally connect an AI provider:** generate or refactor cells, chat about the current notebook, and use inline completion through an OpenAI-compatible endpoint you configure.

`Mod+Enter` runs the current cell; `Shift+Enter` runs it and moves to the next cell. For features unavailable in the native UI, the toolbar can explicitly open the notebook in the official browser editor.

### Connect a notebook to your vault

1. Navigate with `Mod+Alt+↑` and `Mod+Alt+↓`, or use **Previous cell** and **Next cell** in the command palette. Rebind these in Hotkeys. `Mod` means Command on macOS and Ctrl elsewhere.
2. Choose **Open companion note** from the notebook header or command palette. For `lab.py` this creates `lab.py.md` alongside it with an editable `marimo` property, a tag, Wiki links from Markdown cells and references to unique cells. **Show notebook backlinks** lists incoming links. Reopening preserves the note and your edits. It does not regenerate the references.
3. To use one cell elsewhere, select it and choose **Copy interactive cell reference**. Paste the entire snippet. Obsidian indexes the Wiki link. The `marimo-native` block lets you jump to the source and attach to a running notebook. Opening the notebook honors your auto-connect preference.
4. Reading a note never launches Python. Review the source before clicking **Enable interaction**. This runs local Python for the referenced notebook and connects its rendered blocks together. Closing the editor leaves the shared kernel available to the note. **Stop interaction** releases that note's subscriptions. The last user to disconnect releases the kernel.

Copied references include a local identifier and a unique source digest for portability. The plugin tracks edits saved in the editor and file renames observed in the vault. Use **Relink cell** with the source open to resolve missing matches. Editing detaches live blocks. Primary outputs are cached locally as text or supported images, with a source-change warning. Caches, aliases and up to 30 checkpoints per notebook are stored unencrypted under `~/.local/state/obsidian-marimo/library/`, outside vault sync. Results may contain private data. Use manual exports for sharing.

### Notebook tools

Use the notebook header or command palette to compare checkpoints, restore a draft, name a cell, find references, select and move cells, copy or paste code, or inspect dependencies. Check a trusted Python interpreter before switching on the next connection. Import checks are static and may miss dynamic imports. Shift+Tab requests signatures and documentation. Data inspection runs a temporary cell and samples up to 100 rows. The AI tab sends a reviewed note excerpt, question and editable context to the configured provider only when you click Send. Python answers can be inserted as drafts.

### Embed a result in a note

Run a cell, choose **Cell settings → Save snapshot and copy embed**, then paste into a Markdown note. Each capture creates a new file beside the `.py` notebook with the cell position and UTC time in its name. Obsidian renders the `![[filename]]` embed even with the plugin disabled and Python stopped.

Text and console output are saved as literal fenced text in a `.md` file. Charts take priority and export as PNG. Standalone inline raster images retain their format. Snapshots are static and do not update on rerun. Results may contain sensitive data and sync with the vault. Review them before sharing.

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

In Marimo Native settings, select the environment's **Python executable**, not the `marimo` command. Open the [example](docs/examples/marimo-showcase.py), inspect it, and choose **Connect and run** only if you trust its code.

Python file association can be disabled in settings. If another plugin owns `.py`, use the file context menu or command palette to open the native marimo view. **Auto-connect on open** is off for new installations; a previously saved explicit opt-in is preserved.

## Privacy and execution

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

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Release process](docs/RELEASING.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

## License and acknowledgements

Plugin source is [MIT licensed](LICENSE). This is an independent project, not an official marimo or Obsidian product. [marimo](https://github.com/marimo-team/marimo) is a separately installed, Apache-2.0-licensed runtime. Bundled libraries retain their own licenses; see [third-party notices](THIRD_PARTY_NOTICES.md).
