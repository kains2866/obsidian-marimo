import {EditableFileView, MarkdownRenderer, Modal, Notice, Platform, Scope, sanitizeHTMLToDom, setIcon, type Workspace, type WorkspaceLeaf, type TFile, type ViewStateResult} from 'obsidian';
import {EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter} from '@codemirror/view';
import {Compartment, EditorState} from '@codemirror/state';
import {python} from '@codemirror/lang-python';
import {defaultKeymap, history, historyKeymap} from '@codemirror/commands';
import {autocompletion, type CompletionContext, type CompletionResult} from '@codemirror/autocomplete';
import {syntaxHighlighting} from '@codemirror/language';
import {Backend} from './bridge';
import {dragTargetIndex, insertCell, moveCell, nextCellId, removeCell, splitCellCode} from './cells';
import {cellPresentation, mergeCellConfig, readCellConfig, wireConfig, type CellConfig} from './cell-config';
import {nativeHighlight} from './editor-theme';
import {isErrorOutput, isStdinOutput, safeOutput, type BackendMessage, type Cell} from './protocol';
import {isAllowedImageSource, normalizeLinkpath, adaptMarimoTex, isBlockedAttribute, isBlockedElement} from './output-policy';
import {encodeMarkdownCell, headingLevel, outlineEntries, parseMarkdownCell} from './markdown-cell';
import {generateCellCode, refactorCellCode, fetchInlineCompletion, renderFocusedContext, type AIContext} from './ai';
import {inlineSuggestion} from './inline-complete';
import {renderPlotly, renderVega} from './chart-embed';
import {saveSnapshot} from './snapshot';
import {adjacent,previewCount,resolveCell,cellKey} from './notebook-links';
import {batchMove} from './library';
import {callAt,diagnose} from './notebook-tools';
import {openWorkbench,type Tool} from './workbench';
import {copyReference,openCompanion,showBacklinks} from './knowledge';
import type {Session} from './sessions';
import {cellTemplate, type CellKind} from './cell-templates';
import {canAdoptClaim, cellActions, connectionState, environmentLabel, normalizeCellStatus, shouldApplyResult, shouldApplyStopResult, showPrototypeInfo, statusView, toolbarAvailability, type CellStatus, type ConnectionState, type RunPhase} from './status';
import {fileFromViewState} from './file-state';
import {inspectSource} from './inspection';
import {mountWidgets, deliverChatMessage} from './widgets';
import {extractUiElements} from './ui-elements';
import inspectorSource from '../python/inspect_notebook.py';
import type MarimoPlugin from './main';
import type {WriterLease} from './writer-lock';

export const VIEW_TYPE = 'marimo-native-notebook';
/** Cells rendered before the first paint of a read-only preview. */
const PREVIEW_FIRST_SCREEN = 60;
/** How many queued rows are mounted per idle turn. */
const PREVIEW_BATCH = 40;

interface CellEditor {
  view: EditorView;
  editable: Compartment;
}

export class MarimoView extends EditableFileView {
  private filename = '';
  private loadGeneration=0;
  private sourceEditor:EditorView|null=null;
  private inspection:AbortController|null=null;
  private notebookReady=false;
  private connecting=false;
  private lease:WriterLease|null=null;
  private backend: Backend | null = null;
  private editors = new Map<string, CellEditor>();
  private outputs = new Map<string, HTMLElement>();
  private rows = new Map<string,HTMLElement>();
  private multi=new Set<string>();
  private suspended=new Map<string,{host:HTMLElement;state:EditorState;editable:Compartment}>();
  private viewport?:IntersectionObserver;
  private diagnostics=new Map<string,number>();
  private session?:Session;
  get sharedRoots(){return this.session?.roots??new Set<HTMLElement>();}
  hasUnsavedChanges(){return this.dirty;}
  private selectedRow:HTMLElement|null=null;
  cells: Cell[] = [];
  private status!: HTMLElement;
  private toolbar!: HTMLElement;
  private environment!: HTMLElement;
  private body!: HTMLElement;
  private controls: HTMLButtonElement[] = [];
  private connectButton!: HTMLButtonElement;
  private addButton!: HTMLButtonElement;
  private runButton!: HTMLButtonElement;
  private saveButton!: HTMLButtonElement;
  private stopButton!: HTMLButtonElement;
  private interruptButton!: HTMLButtonElement;
  private formatButton!: HTMLButtonElement;
  private aiButton!: HTMLButtonElement;
  private browserButton!: HTMLButtonElement;
  private staleButton!: HTMLButtonElement;
  private restoreButton!: HTMLButtonElement;
  private notice!: HTMLElement;
  private previewNote!: HTMLElement;
  private info!: HTMLElement;
  private busy = false;
  private closed = false;
  private closing:Promise<void>|null=null;
  private dirty = false;
  /** Codes of the notebook exactly as read from the file; drafts compare against it. */
  private baseCodes: string[] = [];
  private runPhase: RunPhase = 'none';
  private changedSinceRun = false;
  private stopping = false;
  private hasDraft = false;
  selectedId: string | null = null;
  /** When this view was last the active leaf; sidebar panels follow the latest. */
  lastActive = 0;
  /** Rows of a large read-only preview still waiting to be mounted. */
  private previewQueue: Cell[] = [];
  private previewTimer: number|null = null;
  private operation = 0;
  /** Latest unsent value per widget, so a fast drag cannot pile up cycles. */
  private widgetPending = new Map<string, unknown>();
  private widgetFlush: Promise<void>|null = null;
  /** Owns Mod-Enter while this view is active; see `onOpen`. */
  private keyScope: Scope|null = null;
  /** The open per-cell popover, if any, and its outside-click handler. */
  private cellMenu: HTMLElement|null = null;
  private menuAnchor: HTMLElement|null = null;
  private menuDismiss: ((event:Event)=>void)|null = null;
  /** Rendered markdown preview per markdown cell; the code stays folded. */
  private markdownPreviews = new Map<string, HTMLElement>();
  /** Markdown cells whose Python source the user explicitly opened. */
  private markdownSourceOpen = new Set<string>();
  /**
   * Markdown cells edit bare markdown: the CodeMirror document holds the text
   * itself, and `encodeMarkdownCell` rebuilds the `mo.md(...)` call on write.
   */
  private markdownMode = new Set<string>();
  /**
   * Cells whose language the user pinned through the menu; the auto-detection
   * that turns `mo.md("…")` typing into a markdown cell stays off for them.
   */
  private markdownLocked = new Set<string>();
  private markdownTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Guards `MarkdownRenderer.render` races: only the latest pass may paint. */
  private markdownSeqs = new Map<string, number>();

  /** Markdown cells whose stored literal is an f-string (`mo.md(f"""…""")`). */
  private markdownFStrings = new Set<string>();
  /** The outline is a dock view; edits are debounced before it is notified. */
  private outlineTimer: ReturnType<typeof setTimeout>|null = null;
  /** A fullscreen output lives on document.body; this is how it goes home. */
  private fullscreenReturn: {el:HTMLElement;parent:Node;next:Node|null}|null = null;
  private fullscreenEsc: ((event:KeyboardEvent)=>void)|null = null;
  private fullscreenOverlay: HTMLElement|null = null;
  /** Kernel-pushed dataflow state for the sidebar variables panel. */
  private variableDecls: {name:string;declared_by:string[];used_by:string[]}[] = [];
  private variableValues = new Map<string,{name:string;datatype:string|null;value:string|null}>();
  private datasets: {name:string;source:string;numRows:number|null;numColumns:number|null;variableName:string|null;columns:{name:string;type:string}[]}[] = [];
  /** Cells whose latest run raised, for the minimap's error color. */
  private erroredCells = new Set<string>();
  constructor(leaf: WorkspaceLeaf, private plugin: MarimoPlugin) {super(leaf);}
  isClosed():boolean {return this.closed;}
  getViewType(): string {return VIEW_TYPE;}
  getDisplayText(): string {return this.file?.basename||this.filename.split('/').pop()||'Marimo Native';}
  canAcceptExtension(extension:string):boolean {return extension.toLowerCase()==='py';}
  getIcon(): string {return 'notebook-pen';}
  getState(): Record<string, unknown> {return {...super.getState(),file:this.file?.path||this.filename,filename:this.file?.path||this.filename};}
  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const filename=fileFromViewState(state);
    await super.setState({...((state&&typeof state==='object')?state:{}),file:filename},result);
  }

  // ---------------------------------------------------------------- state

  private connection(): ConnectionState {
    // A backend object exists before its process reports ready; the toolbar must
    // stay in `connecting` until the session is actually usable.
    return connectionState({hasBackend:this.backend!==null, connecting:this.connecting});
  }
  private updateStatus(): void {
    const view = statusView({connection:this.connection(), run:this.runPhase, dirty:this.dirty, changedSinceRun:this.changedSinceRun, stopping:this.stopping}, this.plugin.t.bind(this.plugin));
    if (this.status.textContent !== view.text) this.status.setText(view.text);
    this.status.dataset.tone = view.tone;
  }
  private updateControls(): void {
    for(const root of this.sharedRoots)root.inert=this.busy||this.runPhase==='running';
    const available = toolbarAvailability({connection:this.connection(), run:this.runPhase, ready:this.notebookReady, hasDraft:this.hasDraft, stopping:this.stopping, busy:this.busy, hasStale:this.hasStaleCells()});
    this.connectButton.hidden = !this.notebookReady || (this.connection() !== 'disconnected' && !this.connecting);
    this.connectButton.disabled = !available.connect;
    // Native marimo keeps a spinner in the top bar while connecting and
    // swaps Run-all for one during a notebook run; mirror both.
    this.connectButton.toggleClass('is-busy',this.connecting);
    setIcon(this.iconHolder(this.connectButton),this.connecting?'loader-2':'plug-zap');
    this.runButton.toggleClass('is-busy',this.runPhase==='running');
    setIcon(this.iconHolder(this.runButton),this.runPhase==='running'?'loader-2':'play');
    this.runButton.disabled = !available.runAll;
    this.saveButton.disabled = !available.save;
    this.stopButton.disabled = !available.stop;
    this.restoreButton.hidden = !available.restore;
    this.interruptButton.hidden = !available.interrupt;
    this.interruptButton.disabled = !available.interrupt;
    this.formatButton.disabled = !available.format;
    this.staleButton.disabled = !available.runStale;
    this.info.hidden = !showPrototypeInfo({ready:this.notebookReady, connection:this.connection()});
    this.body.querySelectorAll<HTMLButtonElement>('button[data-action="run-cell"]').forEach(button => {button.disabled = !available.runAll || button.closest('.marimo-native-cell')?.classList.contains('is-disabled') === true;});
    this.updateCellActions();
    this.updateStatus();
  }

  /** Any row the kernel flagged with stale inputs, or edited since its last run. */
  private hasStaleCells(): boolean {
    if(!this.body) return false;
    return !!this.body.querySelector('.marimo-native-cell[data-stale="true"], .marimo-native-cell[data-cell-status="stale"]');
  }
  private staleCells(): Cell[] {
    const codes=new Map(this.readCells().map(cell=>[cell.id,cell]));
    return Array.from(this.body.querySelectorAll<HTMLElement>('.marimo-native-cell[data-stale="true"], .marimo-native-cell[data-cell-status="stale"]'))
      .map(row=>codes.get(row.dataset.cellId??''))
      .filter((cell): cell is Cell=>cell!==undefined);
  }
  /**
   * The kernel only reports `stale_inputs` in narrow cases; the edit that makes
   * a cell out of date happens in this editor, so it is tracked here. A cell-op
   * that reports execution clears the mark again.
   */
  private markCellStale(cellId:string):void {
    this.session?.live.detach();
    const row=this.rowFor(cellId);
    if(!row||row.dataset.stale==='true')return;
    row.dataset.stale='true';
    this.refreshStaleButton();
  }
  private refreshStaleButton():void {
    if(!this.staleButton)return;
    this.staleButton.disabled=!toolbarAvailability({connection:this.connection(),run:this.runPhase,ready:this.notebookReady,hasDraft:this.hasDraft,stopping:this.stopping,busy:this.busy,hasStale:this.hasStaleCells()}).runStale;
  }

  /** Structural actions depend on the cell's position, so they are set per row. */
  private updateCellActions(): void {
    if(!this.body) return;
    const state = {connection:this.connection(), run:this.runPhase, busy:this.busy};
    if(this.addButton) this.addButton.disabled = !cellActions({...state, count:this.cells.length, index:-1}).add;
    this.cells.forEach((cell, index) => {
      const row=this.rows.get(cell.id);
      if(!row)return;
      const available = cellActions({...state, count:this.cells.length, index});
      const button = (action:string) => row.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`);
      const insert = button('cell-insert'); if(insert) insert.disabled = !available.add;
      const up = button('cell-up'); if(up) up.disabled = !available.up;
      const down = button('cell-down'); if(down) down.disabled = !available.down;
      const remove = button('cell-remove'); if(remove) remove.disabled = !available.remove;
    });
  }
  private refreshEnvironment(): void {
    const python = this.plugin.getPythonPath();
    this.environment.setText(environmentLabel(python));
    this.environment.setAttr('title', python);
  }
  private setCellsReadOnly(): void {
    // reconfigure() only builds the effect; it must be dispatched into the view.
    for (const editor of this.editors.values()) editor.view.dispatch({effects: editor.editable.reconfigure([EditorState.readOnly.of(true), EditorView.editable.of(false)])});
  }
  private showNotice(message: string, tone: 'error'|'info'): void {
    this.notice.setText(message);
    this.notice.dataset.tone = tone;
    this.notice.hidden = !message;
  }

  // ---------------------------------------------------------------- file

  async onLoadFile(file:TFile):Promise<void> {
    const generation=++this.loadGeneration;
    this.inspection?.abort();
    const inspection=new AbortController();this.inspection=inspection;
    this.filename=file.path;this.closed=false;this.notebookReady=false;this.connecting=false;this.baseCodes=[];
    this.runPhase='none';this.changedSinceRun=false;this.dirty=false;this.stopping=false;
    this.hasDraft=false;this.selectedId=null;
    this.showNotice('','info');
    this.updateControls();
    try {
      const source=await this.app.vault.read(file);
      if(generation!==this.loadGeneration||this.closed)return;
      this.showSource(source, this.plugin.t('读取中…','Reading…'));
      const preview=await inspectSource(this.plugin.getPythonPath(),source,inspectorSource,{signal:inspection.signal});
      if(generation!==this.loadGeneration||this.closed)return;
      if(preview.error){
        this.showSource(source, this.plugin.t('只读源码','Read-only source'));
        this.showNotice(this.plugin.t('无法预览单元格：','Could not preview cells: ')+preview.error,'error');
        return;
      }
      this.notebookReady=preview.isMarimo;
      if(preview.isMarimo){
        this.cells=preview.cells;this.baseCodes=preview.cells.map(cell=>cell.code);this.renderCells(true);
        // A draft is worth advertising before connecting: the read-only
        // preview already shows the restore offer.
        this.refreshRecovery();
        // Only an existing explicit opt-in allows opening to execute code.
        if(this.plugin.settings.autoConnect)void this.autoConnect();
      }
      else this.showSource(source, this.plugin.t('普通 Python 脚本 · 只读','Python script · read-only'));
      this.updateControls();
    }catch(error){
      if(generation===this.loadGeneration&&!this.closed)this.showNotice(this.plugin.t('预览失败，原始源码仍可查看：','Preview failed; original source is still available: ')+String(error),'error');
    }
    finally{if(this.inspection===inspection)this.inspection=null;}
  }
  async onUnloadFile(_file:TFile):Promise<void> {
    this.loadGeneration++;
    await this.releaseFileSession();
    this.filename='';
  }
  async onRename(file:TFile):Promise<void> {
    if(file!==this.file||file.path===this.filename)return;
    await super.onRename(file);
    this.loadGeneration++;this.inspection?.abort();this.connecting=false;this.stopping=false;
    this.disconnect();
    this.filename=file.path;
    this.persistDraft();
    this.showNotice(this.plugin.t('文件已重命名，请重新连接。','File renamed; reconnect to continue.'),'info');
    this.updateControls();
  }

  // ---------------------------------------------------------------- shell

  async onOpen(): Promise<void> {
    this.addAction('panels-top-left',this.plugin.t('Notebook 工作台','Notebook tools'),()=>this.tools());
    this.addAction('notebook-tabs',this.plugin.t('打开配套笔记','Open companion note'),()=>this.knowledgeAction('companion',false));
    this.addAction('links-coming-in',this.plugin.t('查看反向链接','Show backlinks'),()=>this.knowledgeAction('backlinks',false));
    this.lastActive=Date.now();
    this.registerEvent(this.app.workspace.on('active-leaf-change',leaf=>{if(leaf?.view===this)this.lastActive=Date.now();}));
    this.contentEl.empty();this.contentEl.addClass('marimo-native');
    this.toolbar = this.contentEl.createDiv({cls:'marimo-native-toolbar'});
    this.toolbar.setAttribute('role','toolbar');
    this.toolbar.setAttribute('aria-label',this.plugin.t('Notebook 操作','Notebook actions'));

    this.connectButton = this.createAction('connect', this.plugin.t('连接并运行','Connect and run'), 'plug-zap', true, () => void this.connect());
    this.connectButton.addClass('mod-cta');
    this.addButton = this.createAction('add-cell', this.plugin.t('新增单元格','Add cell'), 'plus', false, () => this.toggleInsertMenu(this.addButton, this.selectedId));
    this.runButton = this.createAction('run-all', this.plugin.t('运行全部','Run all'), 'play', true, () => void this.perform('run', this.readCells()));
    this.staleButton = this.createAction('run-stale', this.plugin.t('运行陈旧','Run stale'), 'refresh-cw', false, () => void this.runStale());
    this.staleButton.setAttr('aria-label', this.plugin.t('运行输入已变化的单元格','Run cells with stale inputs'));
    this.staleButton.setAttr('title', this.plugin.t('运行输入已变化的单元格','Run cells with stale inputs'));
    this.saveButton = this.createAction('save', this.plugin.t('保存','Save'), 'save', false, () => void this.perform('save', this.readCells()));
    this.formatButton = this.createAction('format', this.plugin.t('格式化','Format'), 'sparkles', false, () => void this.formatCells());
    this.formatButton.setAttr('aria-label', this.plugin.t('用 ruff 格式化全部单元格','Format all cells with ruff'));
    this.formatButton.setAttr('title', this.plugin.t('用 ruff 格式化全部单元格','Format all cells with ruff'));
    this.interruptButton = this.createAction('interrupt', this.plugin.t('中断运行','Interrupt run'), 'circle-stop', true, () => void this.interrupt());
    this.interruptButton.hidden = true;
    this.aiButton = this.createAction('generate-with-ai', this.plugin.t('AI 生成单元格','Generate with AI'), 'bot', false, () => this.startAI());
    this.aiButton.setAttr('aria-label', this.plugin.t('用 AI 生成一个单元格','Generate a cell with AI'));
    this.aiButton.setAttr('title', this.plugin.t('用 AI 生成一个单元格','Generate a cell with AI'));
    // The escape hatch to the parts of marimo this frontend does not rebuild:
    // chat panel, package management, provider settings, copilot.
    this.browserButton = this.createAction('open-browser', this.plugin.t('在浏览器打开','Open in browser'), 'external-link', false, () => void this.openInBrowser());
    this.browserButton.setAttr('aria-label', this.plugin.t('在浏览器中打开原生 marimo 编辑器','Open the native marimo editor in a browser'));
    this.browserButton.setAttr('title', this.plugin.t('在浏览器中打开原生 marimo 编辑器','Open the native marimo editor in a browser'));
    this.stopButton = this.createAction('stop', this.plugin.t('停止并断开','Stop and disconnect'), 'square', false, () => void this.stop());
    this.restoreButton = this.createAction('restore', this.plugin.t('恢复草稿','Restore draft'), 'history', false, () => this.restoreDraft());
    this.controls = [this.runButton, this.saveButton];

    this.toolbar.createDiv({cls:'marimo-native-spacer'});
    this.environment = this.toolbar.createSpan({cls:'marimo-native-environment'});
    this.status = this.toolbar.createSpan({cls:'marimo-native-status', text:this.plugin.t('未连接','Not connected')});
    this.status.setAttribute('role','status');
    this.status.setAttribute('aria-live','polite');

    this.info = this.contentEl.createDiv({cls:'marimo-native-info',text:this.plugin.t('实验原型 · 连接会启动本地 Python，运行代码拥有当前用户权限。仅打开可信文件。','Experimental prototype · Connecting starts local Python. Code runs with your user permissions. Open trusted files only.')});
    this.notice = this.contentEl.createDiv({cls:'marimo-native-notice'});
    this.notice.setAttribute('role','alert');
    this.notice.hidden = true;
    this.previewNote = this.contentEl.createDiv({cls:'marimo-native-preview-note'});
    this.previewNote.hidden = true;
    // The outline lives in Obsidian's right dock; the notebook owns the width.
    this.body = this.contentEl.createDiv({cls:'marimo-native-cells'});

    this.refreshEnvironment();
    // Obsidian's editor keymap claims Mod-Enter before CodeMirror sees it, so the
    // shortcut is registered on a scope of our own. The scope stays pushed while
    // the view exists but only acts when this view is the active one.
    const scope=new Scope(this.app.scope);
    scope.register(['Mod'],'Enter',()=>{
      if(this.closed||this.app.workspace.getActiveViewOfType(MarimoView)!==this)return true;
      const cellId=document.activeElement?.closest<HTMLElement>('.marimo-native-cell')?.dataset.cellId;
      if(!cellId)return true;
      void this.runCell(cellId);
      return false;
    });
    // marimo's rewrite-a-cell shortcut, bound to the same gesture.
    scope.register(['Mod','Shift'],'E',()=>{
      if(this.closed||this.app.workspace.getActiveViewOfType(MarimoView)!==this)return true;
      const cellId=document.activeElement?.closest<HTMLElement>('.marimo-native-cell')?.dataset.cellId;
      if(!cellId)return true;
      this.promptRefactor(cellId);
      return false;
    });
    this.app.keymap.pushScope(scope);
    this.keyScope=scope;
    this.updateControls();
  }

  /**
   * The notebook view a sidebar panel (outline, variables, chat) should follow
   * right now: the active one, else the most recently active. Picking the
   * first leaf would latch onto whichever notebook happened to open first.
   */
  static mostRecent(workspace: Workspace): MarimoView|null {
    const active=workspace.getActiveViewOfType(MarimoView);
    if(active&&!active.isClosed())return active;
    let best:MarimoView|null=null;
    for(const leaf of workspace.getLeavesOfType(VIEW_TYPE)) {
      const view=leaf.view;
      if(view instanceof MarimoView&&!view.isClosed()&&(!best||view.lastActive>best.lastActive))best=view;
    }
    return best;
  }

  private createAction(action:string, label:string, icon:string, withText:boolean, onClick:()=>void):HTMLButtonElement {    const button = this.toolbar.createEl('button',{cls:'marimo-native-action'});
    button.dataset.action = action;
    button.setAttr('aria-label', label);
    button.setAttr('title', label);
    // Obsidian's setIcon only swaps the element's first child and appends the
    // new icon last: with a text span present the span gets eaten on the next
    // swap and icons pile up. Icons therefore live in their own holder span,
    // and every later swap targets that holder, never the button itself.
    const holder = button.createSpan({cls:'marimo-native-action-icon'});
    setIcon(holder, icon);
    if (withText) button.createSpan({text:label});
    else button.addClass('is-icon-only');
    button.onclick = onClick;
    return button;
  }

  private iconHolder(button: HTMLButtonElement): HTMLElement {
    return button.querySelector<HTMLElement>('.marimo-native-action-icon') ?? button;
  }

  private showSource(source:string, caption:string):void {
    this.sourceEditor?.destroy();this.sourceEditor=null;this.body.empty();
    this.previewNote.hidden = true;
    const panel = this.body.createDiv({cls:'marimo-native-source-panel'});
    panel.createDiv({cls:'marimo-native-source-caption',text:caption});
    const host=panel.createDiv({cls:'marimo-native-editor marimo-native-source'});
    this.sourceEditor=new EditorView({parent:host,state:EditorState.create({doc:source,extensions:[python(),lineNumbers(),highlightActiveLine(),highlightActiveLineGutter(),syntaxHighlighting(nativeHighlight),EditorState.readOnly.of(true),EditorView.editable.of(false),EditorView.lineWrapping]})});
  }

  // ---------------------------------------------------------------- session

  private async connect(): Promise<void> {
    if(this.backend || this.closed || this.connecting || this.stopping || !this.notebookReady) return;
    const filename=this.filename;const generation=this.loadGeneration;
    // Claiming a session invalidates any older stop/request that still awaits work.
    this.connecting=true;this.operation++;this.runPhase='none';this.changedSinceRun=false;
    this.updateControls();
    try {
      const lease=await this.plugin.claim(filename, this);
      // stop() or a file switch during the claim: release instead of starting a kernel.
      if(!canAdoptClaim({generation},{generation:this.loadGeneration,closed:this.closed,stopping:this.stopping})) {this.plugin.release(lease);return;}
      this.lease=lease;
      this.session=this.plugin.sessions.get(filename);
      const backend=this.session.backend;
      this.backend = backend;
      await this.session.start(this);
      if(this.closed||this.backend!==backend) {if(this.lease===lease)this.lease=null;this.plugin.release(lease);return;}
      this.showNotice('','info');
      this.refreshEnvironment();
      this.refreshRecovery();
    } catch(error) {
      if(generation!==this.loadGeneration||this.closed)return;
      this.disconnect();
      this.showNotice(String(error),'error');
      new Notice(String(error));
    }finally{
      if(generation===this.loadGeneration)this.connecting=false;
      this.updateControls();
    }
  }

  /** Connect after static preview only when called by an explicit opt-in path. */
  async autoConnect(): Promise<void> {
    const deadline=Date.now()+15_000;
    while(!this.closed&&!this.notebookReady&&Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,50));
    if(this.closed||!this.notebookReady)return;
    await this.connect();
  }

  /** Real disconnect: wait for our own adapter/process group to exit. */
  private async stop(): Promise<void> {
    if(this.stopping||this.closed) return;
    if(!this.backend && !this.connecting) return;
    // Invalidate a claim/start that is still awaited: it must not spawn a kernel
    // after the user has already asked to stop.
    const generation=++this.loadGeneration;
    const operation=++this.operation;
    this.stopping=true;
    const session=this.session;this.session=undefined;
    this.updateControls();
    const backend=this.backend;
    this.backend=null;
    this.connecting=false;
    this.busy=false;
    this.widgetPending.clear();
    this.persistDraft();
    this.setCellsReadOnly();
    this.clearCellStatuses();
    const lease=this.lease;this.lease=null;
    try{await (session?.close()??backend?.close());}
    catch(error){if(this.loadGeneration===generation)this.showNotice(String(error),'error');}
    finally{
      this.plugin.release(lease);
      // The session may have been replaced while the process was closing; only the
      // stop that still owns this file session may reset its state.
      if(shouldApplyStopResult({generation,operation},{generation:this.loadGeneration,operation:this.operation})){
        this.runPhase='none';this.changedSinceRun=false;
        this.stopping=false;
        this.refreshRecovery();
      }
    }
  }

  /**
   * The stored code of a cell given what its editor currently shows. Markdown
   * cells hold bare markdown, so the `mo.md(...)` wrapper is rebuilt here —
   * the .py file never sees raw markdown. Every funnel that turns editor
   * state into `Cell.code` (save, run, draft, reorder) goes through this.
   */
  private cellCode(cellId:string, doc:string): string {
    if(!this.markdownMode.has(cellId))return doc;
    return encodeMarkdownCell(doc,this.markdownFStrings.has(cellId)?'f':'');
  }

  readCells(): Cell[] {
    return this.cells.map(cell => {
      const doc=(this.editors.get(cell.id)?.view.state??this.suspended.get(cell.id)?.state)?.doc.toString();
      return {...cell, code:doc===undefined?cell.code:this.cellCode(cell.id,doc)};
    });
  }
  private async perform(method: 'run'|'save', cells: Cell[]): Promise<void> {
    if(!this.backend || this.busy || this.closed || this.connecting) return;
    const backend=this.backend;const operation=++this.operation;
    this.busy = true;
    if(method==='run'){this.runPhase='running';this.changedSinceRun=false;this.erroredCells.clear();this.publishVariables();}
    this.updateControls();
    try {
      await backend.request(method, {cells});
      if(!shouldApplyResult({backend,operation},{backend:this.backend,operation:this.operation})) return;
      if(method==='save') {
        this.session?.saved(cells);
        this.dirty = JSON.stringify(this.readCells())!==JSON.stringify(cells);
        this.cells=cells.map(cell=>({...cell}));
        this.baseCodes=cells.map(cell=>cell.code);
        if(!this.dirty)this.plugin.recovery.remove(this.filename);
        this.refreshRecovery();
      } else if(this.runPhase==='running') this.runPhase='finished';
    } catch(error) {
      // A stop()/disconnect() during the request already reported the session end;
      // its error must not surface as a run failure of the ended session.
      if(!shouldApplyResult({backend,operation},{backend:this.backend,operation:this.operation})) return;
      if(!this.closed) {this.disconnect();this.showNotice(String(error),'error'); new Notice(String(error));}
    }
    finally {
      if(operation===this.operation){this.busy=false; if(!this.closed)this.updateControls();}
    }
  }

  /** Cancel the in-flight run but keep the kernel and the edits. */
  private async interrupt(): Promise<void> {
    if(!this.backend || this.closed || this.connecting || this.stopping || this.runPhase!=='running') return;
    const backend=this.backend;
    try { await backend.request('interrupt'); }
    catch(error) { if(this.backend===backend && !this.closed) this.showNotice(String(error),'error'); }
    // The run request is still in flight; it publishes `interrupted` itself.
    if(!this.closed) this.updateControls();
  }

  /** Answer a pending `input()`; the prompt row is replaced by the answer. */
  private async answerStdin(value:string, row:HTMLElement): Promise<void> {
    const backend=this.backend;
    if(!backend||row.classList.contains('is-sending')) return;
    row.classList.add('is-sending');
    try {
      await backend.request('stdin', {value});
      row.removeClass('is-sending');
      row.empty();
      row.addClass('is-answered');
      row.createSpan({cls:'marimo-native-stdin-prompt',text:'>'});
      row.createSpan({cls:'marimo-native-stdin-answer',text:value});
    } catch(error) {
      row.removeClass('is-sending');
      this.showNotice(String(error),'error');
    }
  }

  /**
   * A widget change is a reactive cycle of its own. Values are coalesced per
   * element and sent one at a time: two cycles must never share the socket.
   */
  queueWidgetValue(objectId: string, value: unknown): void {
    if(this.closed||!this.backend) return;
    this.session?.mirror(objectId,value);
    if(typeof value==='number')this.syncControl(objectId,value);
    this.widgetPending.set(objectId,value);
    if(!this.widgetFlush) this.widgetFlush=this.flushWidgetQueue().finally(()=>{this.widgetFlush=null;});
  }

  private async flushWidgetQueue(): Promise<void> {
    while(this.widgetPending.size) {
      const backend=this.backend;
      if(!backend||this.closed||this.connecting||this.stopping) {this.widgetPending.clear();return;}
      const [objectId,value]=this.widgetPending.entries().next().value as [string,unknown];
      this.widgetPending.delete(objectId);
      const operation=++this.operation;
      this.busy=true;this.runPhase='running';this.updateControls();
      try {
        await backend.request('ui',{objectId,widgetValue:value});
        if(!shouldApplyResult({backend,operation},{backend:this.backend,operation:this.operation})) return;
        if(this.runPhase==='running')this.runPhase='finished';
      } catch(error) {
        if(!shouldApplyResult({backend,operation},{backend:this.backend,operation:this.operation})) return;
        this.widgetPending.clear();
        if(!this.closed){this.disconnect();this.showNotice(String(error),'error');new Notice(String(error));}
        return;
      } finally {
        if(operation===this.operation){this.busy=false;if(!this.closed)this.updateControls();}
      }
    }
  }

  receive(frame: BackendMessage): void {
    if(this.closed) return;
    if(frame.type==='ready') {
      // The draft is compared against the file it was taken from, never against
      // the edited model, which may now hold added or removed cells.
      const edits=this.dirty?this.readCells():null;
      const fileCodes=frame.cells.map(cell=>cell.code);
      if(edits && JSON.stringify(this.baseCodes)!==JSON.stringify(fileCodes)) {
        this.disconnect();
        this.showNotice(this.plugin.t('原文件已变化，编辑草稿已保留。','Original file changed; edited draft retained.'),'error');
        return;
      }
      this.cells=frame.cells; this.baseCodes=fileCodes; this.renderCells(false);
      // The adapter streams the first cycle after `ready`, so the notebook is
      // executing at this point; `completed-run` publishes the final phase.
      this.runPhase='running';
      this.changedSinceRun=false;
      this.updateControls();
      if(edits) void this.reapplyLocal(edits);
    }
    if(frame.type==='error') {this.disconnect();this.showNotice(frame.error,'error');this.updateControls();}
    if(frame.type!=='event') return;
    const data = frame.data;
    // marimo announces an interrupt with its own event; the following
    // `completed-run` still reports `succeeded`, so order matters here.
    if(data.op==='interrupted') {this.runPhase='interrupted'; this.updateControls(); return;}
    if(data.op==='send-ui-element-message') {
      // Chat widgets stream their replies through this op; route by element id.
      const objectId=typeof data.ui_element==='string'?data.ui_element:'';
      const message=data.message;
      if(objectId&&message&&typeof message==='object')deliverChatMessage(objectId,message as {type?:string;content?:unknown;is_final?:boolean});
      return;
    }
    if(data.op==='completed-run') {
      // `interrupted` must not read as a failure or as a successful run.
      if(data.outcome==='failed') this.runPhase='failed';
      else if(data.outcome==='interrupted') this.runPhase='interrupted';
      else if(this.runPhase!=='interrupted') this.runPhase='finished';
      // Availability changes with the phase: run replaces interrupt.
      this.updateControls();
      return;
    }
    // The kernel broadcasts its dataflow graph, value previews and datasets
    // after every reactive cycle; the sidebar variables panel consumes them.
    if(data.op==='variables') {
      this.variableDecls=Array.isArray(data.variables)
        ? data.variables.filter((entry): entry is {name:string;declared_by:string[];used_by:string[]} =>
            !!entry&&typeof (entry as {name?:unknown}).name==='string')
        : [];
      // Each values broadcast carries only the executing cell's defs, so the
      // map merges across cycles; the declaration graph is the authority on
      // which variables still exist.
      const alive=new Set(this.variableDecls.map(entry=>entry.name));
      for(const name of [...this.variableValues.keys()]) if(!alive.has(name))this.variableValues.delete(name);
      this.publishVariables();
      return;
    }
    if(data.op==='variable-values') {
      if(Array.isArray(data.variables))for(const entry of data.variables) {
        if(entry&&typeof (entry as {name?:unknown}).name==='string') {
          this.variableValues.set((entry as {name:string}).name,{
            name:(entry as {name:string}).name,
            datatype:(entry as {datatype?:unknown}).datatype===null||typeof (entry as {datatype?:unknown}).datatype==='string'?(entry as {datatype:string|null}).datatype:null,
            value:(entry as {value?:unknown}).value===null||typeof (entry as {value?:unknown}).value==='string'?(entry as {value:string|null}).value:null,
          });
        }
      }
      this.publishVariables();
      return;
    }
    if(data.op==='datasets') {
      // The kernel sends rich DataTables; keep what the panel can show.
      this.datasets=Array.isArray(data.tables)
        ? data.tables.filter((entry): entry is Record<string,unknown>=>!!entry&&typeof (entry as {name?:unknown}).name==='string')
            .map(entry=>{
              const columns=Array.isArray(entry.columns)
                ? entry.columns.filter((column): column is {name:string;type:string} =>
                    !!column&&typeof (column as {name?:unknown}).name==='string')
                    .map(column=>({name:column.name,type:typeof column.type==='string'?column.type:''}))
                : [];
              return {
                name:String(entry.name),
                source:typeof entry.source==='string'?entry.source:'',
                numRows:typeof entry.num_rows==='number'?entry.num_rows:null,
                numColumns:typeof entry.num_columns==='number'?entry.num_columns:null,
                variableName:typeof entry.variable_name==='string'?entry.variable_name:null,
                columns,
              };
            })
        : [];
      this.publishVariables();
      return;
    }
    if(data.op!=='cell-op') return;
    const target = this.outputs.get(String(data.cell_id));
    if(!target) return;
    const display=target.querySelector<HTMLElement>('.marimo-native-display')!;
    const consoleEl=target.querySelector<HTMLElement>('.marimo-native-console')!;
    if(data.output) {
      if((data.output as Record<string,unknown>).channel==='marimo-error') {
        this.runPhase='failed';
        this.erroredCells.add(String(data.cell_id));
      }
      // A static markdown cell paints itself locally with Obsidian's renderer;
      // the kernel's pre-rendered copy would only duplicate it. A dynamic one
      // (f-string with `{slots}`) cannot be rendered locally at all — its
      // kernel output is the only truthful view. Console output and errors
      // always pass through.
      const row=target.closest('.marimo-native-cell');
      const suppress=!!row?.classList.contains('is-markdown')
        && (data.output as Record<string,unknown>).mimetype==='text/markdown'
        && !this.markdownFStrings.has(String(data.cell_id));
      display.empty();
      if(!suppress)this.renderOutput(display, data.output);
      const id=String(data.cell_id);
      if(isErrorOutput(data.output)){
        const trace=display.textContent??'';
        const line=trace.match(/(?:line\s+|\.py:)(\d+)/i);
        if(line)this.issueAt(id,Number(line[1]),1,trace.trim().split('\n').at(-1)?.slice(0,140)??'Error');
      }else this.rowFor(id)?.querySelector('.marimo-diagnostic')?.remove();
    }
    if(Array.isArray(data.console)) {if(data.console.length===0)consoleEl.empty(); else for(const output of data.console)this.renderOutput(consoleEl,output);}
    else if(data.console) this.renderOutput(consoleEl,data.console);
    this.syncOutputState(target);
    const cellStatus=normalizeCellStatus(data.status, data.stale_inputs);
    if(cellStatus!=='unknown')this.applyCellStatus(String(data.cell_id),cellStatus);
    this.updateStatus();
  }

  // ---------------------------------------------------------------- cells

  private renderCells(readOnly=false): void {
    this.disposeViewport();this.multi.clear();
    if(!readOnly&&this.cells.length>80){
      this.viewport=new IntersectionObserver(entries=>{
        for(const entry of entries){
          const row=entry.target as HTMLElement,id=row.dataset.cellId!;
          if(this.rows.get(id)!==row)continue;
          if(entry.isIntersecting){this.wake(id);continue;}
          const editor=this.editors.get(id);
          if(!editor||editor.view.hasFocus||this.markdownMode.has(id)||this.busy)continue;
          const host=editor.view.dom.parentElement!;
          host.style.minHeight=`${Math.max(36,host.clientHeight)}px`;
          this.suspended.set(id,{host,state:editor.view.state,editable:editor.editable});
          editor.view.destroy();this.editors.delete(id);
        }
      },{root:this.contentEl,rootMargin:'650px'});
    }
    if(this.previewTimer!==null){clearTimeout(this.previewTimer);this.previewTimer=null;}
    this.previewQueue=[];
    this.sourceEditor?.destroy();this.sourceEditor=null;
    for(const editor of this.editors.values()) editor.view.destroy();
    this.editors.clear(); this.outputs.clear();this.rows.clear();this.selectedRow=null;
    this.markdownPreviews.clear(); this.markdownSourceOpen.clear(); this.markdownSeqs.clear();
    // `markdownMode` is rebuilt per row below; `markdownLocked` is the user's
    // explicit language choice and outlives re-renders.
    this.markdownMode.clear();
    for(const timer of this.markdownTimers.values()) clearTimeout(timer);
    this.markdownTimers.clear();
    // A re-render replaces every row; a fullscreen output must go home first.
    this.exitOutputFullscreen();
    this.body.empty();
    this.previewNote.hidden = !readOnly;
    if(readOnly) this.previewNote.setText(this.plugin.t('只读预览 · 连接后可编辑并运行单元格','Read-only preview · Connect to edit and run cells'));
    if(!this.cells.length) {
      this.body.createDiv({cls:'marimo-native-empty',text:this.plugin.t('此 Notebook 没有单元格。','This notebook has no cells.')});
      return;
    }
    // A read-only preview of a very large notebook is static: rendering it in
    // one go costs ~12ms per cell (a CodeMirror instance each), so the first
    // screen appears immediately and the rest fills in while idle. A connected
    // notebook is rendered whole — a late frame would otherwise paint into a
    // row that does not exist yet.
    const firstScreen=readOnly?Math.min(this.cells.length,PREVIEW_FIRST_SCREEN):this.cells.length;
    for(const cell of this.cells.slice(0,firstScreen)) this.renderCell(cell,readOnly);
    if(firstScreen<this.cells.length) this.renderRestInBackground(readOnly);
    // Re-rendering replaces every row, so the previous selection must be restored
    // or the accent rail would silently vanish after connecting.
    if(this.selectedId && this.cells.some(cell=>cell.id===this.selectedId)) this.selectCell(this.selectedId, true);
    this.reflowColumns();
    this.updateControls();
    this.refreshOutline();
  }

  private async renderRestInBackground(readOnly:boolean): Promise<void> {
    this.previewQueue=this.cells.slice(PREVIEW_FIRST_SCREEN);
    this.previewTimer=window.setTimeout(()=>this.renderQueueStep(readOnly),32);
  }

  private renderQueueStep(readOnly:boolean): void {
    this.previewTimer=null;
    if(this.closed)return;
    const chunk=this.previewQueue.splice(0,PREVIEW_BATCH);
    for(const cell of chunk) this.renderCell(cell,readOnly);
    if(this.previewQueue.length) {
      this.previewTimer=window.setTimeout(()=>this.renderQueueStep(readOnly),16);
      return;
    }
    this.reflowColumns();
    this.updateControls();
  }

  /** Keep the remaining preview work on the background timer. */
  private flushPreviewQueue(target:string): void {
    if(this.rows.has(target))return;
    const chunk=this.previewQueue.splice(0,previewCount(this.previewQueue,target));
    if(!chunk.length)return;
    for(const cell of chunk) this.renderCell(cell,true);
    this.reflowColumns();
    this.updateControls();
  }

  private disposeViewport():void {
    this.viewport?.disconnect();this.viewport=undefined;this.suspended.clear();
    for(const timer of this.diagnostics.values())window.clearTimeout(timer);
    this.diagnostics.clear();
  }
  private wake(id:string):void {
    const cached=this.suspended.get(id);if(!cached)return;
    this.suspended.delete(id);
    cached.host.setCssStyles({minHeight:''});
    const view=new EditorView({parent:cached.host,state:cached.state});
    if(!this.backend)view.dispatch({effects:cached.editable.reconfigure([EditorState.readOnly.of(true),EditorView.editable.of(false)])});
    this.editors.set(id,{view,editable:cached.editable});
  }
  private renderCell(cell:Cell, readOnly:boolean): HTMLElement {
    const config=readCellConfig(cell.config);
    cell.config=config;
    const presentation=cellPresentation(config);
    const row=this.body.createDiv({cls:'marimo-native-cell'});
    this.rows.set(cell.id,row);
    row.tabIndex=-1;
    row.dataset.cellId = cell.id;
    row.addEventListener('pointerdown',event=>{
      this.wake(cell.id);
      if((event.metaKey||event.ctrlKey||event.shiftKey)&&!(event.target as HTMLElement).closest('.cm-editor,button,input,textarea')){
        event.preventDefault();this.toggleBatch(cell.id,event.shiftKey);
      }
      this.selectCell(cell.id);
    });
    row.addEventListener('focusin',()=>this.selectCell(cell.id));

    const gutter=row.createDiv({cls:'marimo-native-gutter'});
    const run=gutter.createEl('button',{cls:'marimo-native-run'});
    run.dataset.action='run-cell';
    run.hidden=readOnly;
    // A disabled cell can be edited but never executed; the kernel would skip it.
    run.disabled=presentation.disabled;
    run.setAttr('aria-label',this.plugin.t('运行此块','Run this cell'));
    run.setAttr('title',this.plugin.t('运行此块','Run this cell'));
    setIcon(run,'play');
    run.onclick=()=>void this.runCell(cell.id);

    const content=row.createDiv({cls:'marimo-native-cell-content'});
    // A cell that is just `mo.md(<literal>)` is prose: the editor holds the
    // bare markdown itself (like the marimo editor) and Obsidian renders it
    // natively; the Python wrapper is rebuilt on write and never shown.
    const markdown=this.plugin.settings.renderMarkdown
      && !this.markdownLocked.has(cell.id) ?parseMarkdownCell(cell.code):null;
    if(markdown) {
      row.addClass('is-markdown');
      this.markdownMode.add(cell.id);
      if(markdown.prefix==='f')this.markdownFStrings.add(cell.id);
      else this.markdownFStrings.delete(cell.id);
      if(this.markdownSourceOpen.has(cell.id)) row.addClass('is-source-open');
    } else if(!readOnly) {
      // The native editor collapses a code cell with a chevron on its left
      // edge; our equivalent flips the persisted `hide_code` config. Markdown
      // rows fold on their own, so they never need it.
      const collapse=gutter.createEl('button',{cls:'marimo-native-collapse'});
      collapse.dataset.action='collapse-cell';
      collapse.setAttr('aria-label',this.plugin.t('折叠/展开代码','Collapse or expand code'));
      collapse.onclick=()=>{
        const current=readCellConfig(this.cells.find(item=>item.id===cell.id)?.config);
        void this.setCellConfig(cell.id,{hideCode:!current.hideCode});
      };
      setIcon(collapse,presentation.hideCode?'chevron-down':'chevron-up');
    }
    // Native marimo gives markdown cells their own editor chrome: a compact
    // formatting toolbar, shown only while the cell is being edited.
    if(markdown&&!readOnly)this.markdownToolbar(content,cell.id);
    const host=content.createDiv({cls:'marimo-native-editor'});
    const editable=new Compartment();
    // A markdown cell edits prose: no Python tokens, no kernel completion.
    const language=markdown?[]:[python(),autocompletion({override:[context=>this.completeAt(cell.id,context)],activateOnTyping:true})];
    // Ghost text needs an AI provider and an editable Python cell.
    const inline=(!markdown&&!readOnly&&this.plugin.settings.aiInline&&this.plugin.settings.aiBaseUrl&&this.plugin.settings.aiApiKey)
      ?[inlineSuggestion(({prefix,suffix})=>this.fetchInline(prefix,suffix))]:[];
    const state=EditorState.create({doc:markdown?markdown.markdown:cell.code,extensions:[editable.of([EditorState.readOnly.of(readOnly),EditorView.editable.of(!readOnly)]),...language,...inline,lineNumbers(),highlightActiveLine(),highlightActiveLineGutter(),history(),
      // Notebook gestures come before the default keymap so Shift-Enter runs
      // instead of inserting a newline.
      keymap.of([
        {key:'Mod-Enter', run:()=>{void this.runCell(cell.id);return true;}},
        {key:'Shift-Tab',run:()=>{void this.helpAt(cell.id);return true;}},
        {key:'Shift-Enter', run:()=>{void this.runCellAndAdvance(cell.id);return true;}},
        // The reorder shortcuts mirror the marimo menu; unused combinations in
        // Obsidian's default map are free, taken ones simply keep working.
        {key:'Mod-Shift-9', run:()=>{this.shiftCell(cell.id,-1);return true;}},
        {key:'Mod-Shift-0', run:()=>{this.shiftCell(cell.id,1);return true;}},
        {key:'Mod-Shift-1', run:()=>{this.moveCellEdge(cell.id,'top');return true;}},
        {key:'Mod-Shift-2', run:()=>{this.moveCellEdge(cell.id,'bottom');return true;}},
      ]),
      keymap.of([...defaultKeymap,...historyKeymap]),syntaxHighlighting(nativeHighlight),EditorView.lineWrapping,EditorView.updateListener.of(update=>{
      if(update.focusChanged&&update.view.hasFocus)this.selectCell(cell.id);
      if(update.docChanged){
        this.dirty=true;
        if(this.runPhase!=='none')this.changedSinceRun=true;
        this.updateStatus();
        // The code no longer matches what the kernel executed.
        this.markCellStale(cell.id);
        if(!markdown)this.scheduleDiagnostic(cell.id,update.state.doc.toString());
        this.scheduleMarkdownRefresh(cell.id);
      }
    }),EditorView.theme({'&':{fontFamily:'var(--font-monospace)',fontSize:'var(--code-size)'},'.cm-content':{caretColor:'var(--text-normal)'},'.cm-gutters':{backgroundColor:'transparent',color:'var(--text-faint)',border:'none'},'&.cm-focused':{outline:'none'}})]});
    const defer=this.viewport&&!markdown&&this.rows.size>12;
    const editor=defer?null:new EditorView({parent:host,state});
    if(editor)this.editors.set(cell.id,{view:editor,editable});
    else {
      host.style.minHeight=`${Math.min(500,state.doc.lines*24+16)}px`;
      this.suspended.set(cell.id,{host,state,editable});
    }
    this.viewport?.observe(row);
    if(markdown&&!readOnly&&editor) {
      // Native behavior: clicking away collapses the editor and leaves the
      // pure rendered view, exactly like marimo's hide_code markdown cells.
      editor.dom.addEventListener('focusout',()=>{
        setTimeout(()=>{
          if(this.closed)return;
          const live=this.rowFor(cell.id);
          if(live&&live.classList.contains('is-source-open')&&!live.contains(document.activeElement))this.closeMarkdownSource(cell.id);
        },0);
      });
    }
    if(!readOnly) {
      // Hover-revealed so the notebook reads as prose, not as a control panel.
      const actions=content.createDiv({cls:'marimo-native-cell-actions'});
      // Only meaningful on markdown rows; CSS hides it everywhere else so the
      // button can appear the moment an edit turns a cell into prose.
      this.cellAction(actions,'cell-source','code',this.plugin.t('编辑/收起 Markdown','Toggle markdown editor'),() => this.toggleMarkdownSource(cell.id));
      this.cellAction(actions,'cell-insert','plus',this.plugin.t('在下方插入单元格','Insert cell below'),(event) => this.toggleInsertMenu(event.currentTarget as HTMLElement,cell.id));
      this.cellAction(actions,'cell-up','arrow-up',this.plugin.t('上移','Move up'),() => this.shiftCell(cell.id,-1));
      this.cellAction(actions,'cell-down','arrow-down',this.plugin.t('下移','Move down'),() => this.shiftCell(cell.id,1));
      const drag=this.cellAction(actions,'cell-drag','grip-vertical',this.plugin.t('拖动排序','Drag to reorder'),()=>{});
      drag.addClass('marimo-native-drag-handle');
      drag.addEventListener('pointerdown',event=>this.startCellDrag(event,cell.id));
      this.cellAction(actions,'cell-config','more-horizontal',this.plugin.t('单元格设置','Cell settings'),(event) => this.toggleCellMenu(event.currentTarget as HTMLElement,cell.id));
      this.cellAction(actions,'cell-remove','trash-2',this.plugin.t('删除此单元格','Delete this cell'),() => void this.deleteCell(cell.id));
    }
    // Native-marimo layout: the markdown you write sits on top, the live
    // render follows underneath — the same top-to-bottom reading order as a
    // code cell with its output.
    const preview=content.createDiv({cls:'marimo-native-markdown'});
    preview.setAttr('aria-label',this.plugin.t('Markdown 单元格 · 点击编辑 Markdown','Markdown cell · click to edit markdown'));
    if(markdown) {
      this.markdownPreviews.set(cell.id,preview);
      preview.addEventListener('click',()=>{this.openMarkdownSource(cell.id);});
      // A dynamic markdown cell renders through the kernel: its `{slots}`
      // need live variable values no local renderer has.
      if(markdown.prefix==='f')this.clearMarkdownPreview(cell.id);
      else void this.renderMarkdownPreview(cell.id,markdown.markdown);
    }
    const output=content.createDiv({cls:'marimo-native-output markdown-rendered'});
    output.createDiv({cls:'marimo-native-display'});
    output.createDiv({cls:'marimo-native-console'});
    // Native marimo reveals a fullscreen control on output hover; the output
    // detaches to the document root so host zoom/transforms cannot bend the
    // fixed-position overlay (the same lesson the floating menus taught).
    const fullscreen=output.createEl('button',{cls:'marimo-native-fullscreen'});
    fullscreen.dataset.action='output-fullscreen';
    fullscreen.setAttr('aria-label',this.plugin.t('全屏输出','Fullscreen output'));
    fullscreen.setAttr('title',this.plugin.t('全屏输出','Fullscreen output'));
    setIcon(fullscreen,'maximize');
    fullscreen.onclick=event=>{event.stopPropagation();this.toggleOutputFullscreen(output);};
    this.outputs.set(cell.id,output);
    if(markdown) {
      // Native marimo opens the editor when the rendered markdown is
      // double-clicked. Static rows already edit on a single preview click,
      // but a dynamic cell's render lives in the kernel output region, which
      // had no gesture at all — only the hover rail reached the editor.
      output.addEventListener('dblclick',()=>this.openMarkdownSource(cell.id));
      output.setAttr('aria-label',this.plugin.t('Markdown 单元格 · 双击编辑 Markdown','Markdown cell · double-click to edit markdown'));
    }
    this.applyCellConfig(row,cell.id);
    return row;
  }

  /** Reflect one cell's config onto its row without rebuilding the editor. */
  private applyCellConfig(row:HTMLElement, cellId:string): void {
    const cell=this.cells.find(item=>item.id===cellId);
    const presentation=cellPresentation(readCellConfig(cell?.config));
    row.toggleClass('is-disabled',presentation.disabled);
    row.toggleClass('is-code-hidden',presentation.hideCode);
    row.toggleClass('is-output-clamped',presentation.clampOutput);
    const run=row.querySelector<HTMLButtonElement>('button[data-action="run-cell"]');
    // `updateControls` owns the rest of the availability rules.
    if(run)run.disabled=presentation.disabled;
    const collapse=row.querySelector<HTMLElement>('button[data-action="collapse-cell"]');
    if(collapse)setIcon(collapse,presentation.hideCode?'chevron-down':'chevron-up');
    // CodeMirror measures on its own, but a hidden host has a zero size.
    if(!presentation.hideCode)this.editors.get(cellId)?.view.requestMeasure();
  }

  // ------------------------------------------------------------ markdown cells

  /** Folded source is one click away; folding again repaints the preview. */
  private toggleMarkdownSource(cellId:string): void {
    const row=this.rowFor(cellId);
    if(!row)return;
    if(row.hasClass('is-source-open'))this.closeMarkdownSource(cellId);
    else this.openMarkdownSource(cellId);
  }
  private openMarkdownSource(cellId:string): void {
    const row=this.rowFor(cellId);
    if(!row||!row.hasClass('is-markdown'))return;
    row.addClass('is-source-open');
    this.markdownSourceOpen.add(cellId);
    this.editors.get(cellId)?.view.focus();
  }
  private closeMarkdownSource(cellId:string): void {
    this.rowFor(cellId)?.removeClass('is-source-open');
    this.markdownSourceOpen.delete(cellId);
    this.refreshMarkdownNow(cellId);
  }

  /** Native-style markdown chrome: bold/italic/code/heading/link/list. */
  private markdownToolbar(host:HTMLElement, cellId:string): void {
    const bar=host.createDiv({cls:'marimo-native-md-toolbar'});
    bar.setAttribute('role','toolbar');
    bar.setAttribute('aria-label',this.plugin.t('Markdown 格式','Markdown formatting'));
    const tool=(action:string,icon:string,label:string,onClick:()=>void)=>{
      const button=bar.createEl('button',{cls:'marimo-native-md-tool'});
      button.dataset.mdAction=action;
      button.setAttr('aria-label',label);
      button.setAttr('title',label);
      setIcon(button,icon);
      button.onclick=event=>{event.preventDefault();onClick();};
      return button;
    };
    const wrap=(before:string,after:string)=>this.wrapMarkdownSelection(cellId,before,after);
    tool('md-bold','bold',this.plugin.t('加粗','Bold'),()=>wrap('**','**'));
    tool('md-italic','italic',this.plugin.t('斜体','Italic'),()=>wrap('*','*'));
    tool('md-code','code',this.plugin.t('代码','Code'),()=>wrap('`','`'));
    const heading=tool('md-heading','heading-1',this.plugin.t('标题','Heading'),()=>this.cycleMarkdownHeading(cellId,heading));
    const editor=this.editors.get(cellId)?.view;
    if(editor)this.setHeadingIcon(heading,headingLevel(editor.state.doc.lineAt(editor.state.selection.main.from).text));
    tool('md-link','link',this.plugin.t('链接','Link'),()=>wrap('[',']()'));
    tool('md-list','list',this.plugin.t('列表','List'),()=>this.cycleMarkdownLines(cellId,'- '));
  }

  /**
   * Wrap the selection with markers; a second click unwraps, whether the
   * selection itself carries the markers or they sit just outside it (the
   * common "select the word, click bold twice" flow).
   */
  private wrapMarkdownSelection(cellId:string,before:string,after:string): void {
    const editor=this.editors.get(cellId)?.view;
    if(!editor)return;
    const sel=editor.state.selection.main;
    const text=editor.state.sliceDoc(sel.from,sel.to);
    if(text.startsWith(before)&&text.endsWith(after)&&text.length>=before.length+after.length) {
      // The markers are part of the selection: keep the interior only.
      const inner=text.slice(before.length,text.length-after.length);
      editor.dispatch({changes:{from:sel.from,to:sel.to,insert:inner},selection:{anchor:sel.from,head:sel.from+inner.length}});
      editor.focus();
      return;
    }
    const outerFrom=sel.from-before.length;
    const outerTo=sel.to+after.length;
    if(outerFrom>=0&&outerTo<=editor.state.doc.length
      &&editor.state.sliceDoc(outerFrom,sel.from)===before
      &&editor.state.sliceDoc(sel.to,outerTo)===after) {
      // The markers hug the selection: drop them and keep the word selected.
      editor.dispatch({changes:[{from:outerFrom,to:sel.from,insert:''},{from:sel.to,to:outerTo,insert:''}],selection:{anchor:outerFrom,head:outerFrom+(sel.to-sel.from)}});
      editor.focus();
      return;
    }
    editor.dispatch({changes:{from:sel.from,to:sel.to,insert:before+text+after},selection:{anchor:sel.from+before.length,head:sel.from+before.length+text.length}});
    editor.focus();
  }

  /** Toggle a line prefix (heading level or list marker) over the selection. */
  private cycleMarkdownLines(cellId:string,prefix:string): void {
    const editor=this.editors.get(cellId)?.view;
    if(!editor)return;
    const sel=editor.state.selection.main;
    const first=editor.state.doc.lineAt(sel.from).number;
    const last=editor.state.doc.lineAt(sel.to).number;
    const lines=Array.from({length:last-first+1},(_,index)=>editor.state.doc.line(first+index));
    const marked=lines.every(line=>line.text.startsWith(prefix));
    const pattern=prefix==='## '?/^#{1,6}\s*/:/^(?:[-*]|\d+\.)\s+/;
    editor.dispatch({changes:lines.map(line=>{
      const stripped=line.text.replace(pattern,'');
      return {from:line.from,to:line.to,insert:marked?stripped:prefix+stripped};
    })});
    editor.focus();
  }

  /**
   * Cycle the heading level none → H1 → H2 → H3 → none over the selection
   * and mirror the new level in the toolbar icon, so the button reads like
   * the native toolbar instead of advertising one fixed level.
   */
  private cycleMarkdownHeading(cellId:string,button:HTMLButtonElement): void {
    const editor=this.editors.get(cellId)?.view;
    if(!editor)return;
    const sel=editor.state.selection.main;
    const first=editor.state.doc.lineAt(sel.from).number;
    const last=editor.state.doc.lineAt(sel.to).number;
    const lines=Array.from({length:last-first+1},(_,index)=>editor.state.doc.line(first+index));
    const level=headingLevel(lines[0]!.text);
    const next=level>=3?0:level+1;
    const prefix=next===0?'':'#'.repeat(next)+' ';
    editor.dispatch({changes:lines.map(line=>({
      from:line.from,
      to:line.to,
      insert:prefix+line.text.replace(/^#{1,6}\s+/,''),
    }))});
    this.setHeadingIcon(button,next);
    editor.focus();
  }

  /** The heading icon follows the level; a plain heading marks "no level". */
  private setHeadingIcon(button:HTMLButtonElement,level:number): void {
    setIcon(button,level>=1&&level<=3?`heading-${level}`:'heading');
  }

  /**
   * Language switch, markdown → code: the editor shows the stored `mo.md(...)`
   * call, exactly what the file keeps. The lock stops the auto-detection from
   * instantly converting the cell back to markdown.
   */
  private convertMarkdownToCode(cellId:string): void {
    const row=this.rowFor(cellId);
    const editor=this.editors.get(cellId);
    if(!row||!editor||!this.markdownMode.has(cellId))return;
    const doc=editor.view.state.doc.toString();
    this.markdownLocked.add(cellId);
    this.markdownMode.delete(cellId);
    row.removeClass('is-markdown','is-source-open');
    this.markdownSourceOpen.delete(cellId);
    this.markdownPreviews.get(cellId)?.empty();
    this.markdownPreviews.delete(cellId);
    editor.view.dispatch({changes:{from:0,to:doc.length,insert:encodeMarkdownCell(doc,this.markdownFStrings.has(cellId)?'f':'')}});
    editor.view.requestMeasure();
    editor.view.focus();
    this.updateStatus();
  }

  /**
   * Language switch, code → markdown: the Python text survives as a fenced
   * code block inside the markdown, so running the cell still shows the code
   * instead of misreading it as prose.
   */
  private convertCodeToMarkdown(cellId:string): void {
    const row=this.rowFor(cellId);
    const editor=this.editors.get(cellId);
    if(!row||!editor||this.markdownMode.has(cellId))return;
    const doc=editor.view.state.doc.toString();
    const markdown=doc.trim()===''?'':'```python\n'+doc+(doc.endsWith('\n')?'':'\n')+'```';
    this.markdownLocked.delete(cellId);
    this.markdownMode.add(cellId);
    row.addClass('is-markdown');
    row.removeClass('is-source-open');
    this.markdownSourceOpen.delete(cellId);
    editor.view.dispatch({changes:{from:0,to:doc.length,insert:markdown}});
    editor.view.requestMeasure();
    editor.view.focus();
    this.updateStatus();
  }

  private scheduleMarkdownRefresh(cellId:string): void {
    const timer=this.markdownTimers.get(cellId);
    if(timer)clearTimeout(timer);
    this.markdownTimers.set(cellId,setTimeout(()=>{
      this.markdownTimers.delete(cellId);
      this.refreshMarkdownNow(cellId);
    },250));
  }

  /**
   * Re-read the edited document. A markdown cell repaints its preview from the
   * bare markdown; a Python cell whose code becomes a single `mo.md(<literal>)`
   * switches over — unless the user pinned its language through the menu.
   */
  private refreshMarkdownNow(cellId:string): void {
    const row=this.rowFor(cellId);
    const editor=this.editors.get(cellId);
    if(!row||!editor)return;
    const doc=editor.view.state.doc.toString();
    if(this.markdownMode.has(cellId)) {
      // The document is the markdown text itself; nothing to parse. A static
      // cell repaints its local preview on every edit — also while the editor
      // is open, that is the live side-by-side view. A dynamic cell leaves
      // the stage to the kernel output below instead.
      const preview=row.querySelector<HTMLElement>('.marimo-native-markdown');
      if(preview)this.markdownPreviews.set(cellId,preview);
      if(this.markdownFStrings.has(cellId))this.clearMarkdownPreview(cellId);
      else void this.renderMarkdownPreview(cellId,doc);
      this.scheduleOutlineRefresh();
      return;
    }
    const parsed=this.markdownLocked.has(cellId)?null:parseMarkdownCell(doc);
    if(!parsed) {
      row.removeClass('is-markdown','is-source-open');
      this.markdownSourceOpen.delete(cellId);
      this.markdownFStrings.delete(cellId);
      // The stale preview must not linger next to the real kernel output.
      this.markdownPreviews.get(cellId)?.empty();
      this.markdownPreviews.delete(cellId);
      editor.view.requestMeasure();
      this.scheduleOutlineRefresh();
      return;
    }
    row.addClass('is-markdown');
    this.markdownMode.add(cellId);
    if(parsed.prefix==='f')this.markdownFStrings.add(cellId);
    else this.markdownFStrings.delete(cellId);
    // The outline gains or loses entries when a cell changes language.
    this.scheduleOutlineRefresh();
    // The editor switches to the bare markdown; the write-back path rebuilds
    // the wrapper. Dispatching re-enters this method through the debounce and
    // lands in the markdown branch above, so no loop is possible.
    editor.view.dispatch({changes:{from:0,to:doc.length,insert:parsed.markdown}});
    // A previous non-markdown edit dropped the container registration; the
    // preview element itself is still in the row, so re-attach it.
    const preview=row.querySelector<HTMLElement>('.marimo-native-markdown');
    if(preview)this.markdownPreviews.set(cellId,preview);
    if(!row.hasClass('is-source-open'))void this.renderMarkdownPreview(cellId,parsed.markdown);
  }

  /**
   * A dynamic (f-string) markdown cell cannot be rendered locally: the
   * kernel's output is the only truthful view, so the local preview steps
   * aside. Bumping the sequence also cancels any in-flight local render.
   */
  private clearMarkdownPreview(cellId:string): void {
    this.markdownSeqs.set(cellId,(this.markdownSeqs.get(cellId)??0)+1);
    this.markdownPreviews.get(cellId)?.empty();
  }

  /** Paint the cell's markdown with Obsidian's own renderer. */
  private async renderMarkdownPreview(cellId:string, text:string): Promise<void> {    const target=this.markdownPreviews.get(cellId);
    if(!target)return;
    const seq=(this.markdownSeqs.get(cellId)??0)+1;
    this.markdownSeqs.set(cellId,seq);
    const sink=document.createElement('div');
    try{
      await MarkdownRenderer.render(this.app,text,sink,this.filename,this);
    }catch(error){
      // A failed render must not leave a blank cell; plain text stays readable.
      console.error('marimo markdown render failed',error);
      sink.createDiv({cls:'marimo-native-text',text});
    }
    // A newer edit or a rebuilt row owns the container now.
    if(seq!==this.markdownSeqs.get(cellId)||this.markdownPreviews.get(cellId)!==target)return;
    target.empty();
    while(sink.firstChild)target.appendChild(sink.firstChild);
  }

  /**
   * The cell menu is a small popover of our own rather than `Menu`: the host
   * menu is drawn by a native layer, which makes it impossible to verify and
   * leaves the notebook with two visual languages.
   */
  private toggleCellMenu(button:HTMLElement, cellId:string): void {
    if(this.cellMenu?.dataset.cellId===cellId){this.closeCellMenu();return;}
    this.closeCellMenu();
    const row=this.rowFor(cellId);
    const cell=this.cells.find(item=>item.id===cellId);
    if(!row||!cell)return;
    const config=readCellConfig(cell.config);
    const menu=this.openFloatingMenu(button);
    menu.dataset.cellId=cellId;
    menu.setAttribute('role','menu');
    menu.setAttribute('aria-label',this.plugin.t('单元格设置','Cell settings'));
    // Groups read top-down like the marimo menu: edit, then display, then move.
    const item=(action:string, icon:string, label:string, onClick:()=>void, kbd?:string) => {
      const entry=menu.createEl('button',{cls:'marimo-native-cell-menu-item'});
      entry.dataset.menuAction=action;
      entry.setAttribute('role','menuitem');
      setIcon(entry,icon);
      entry.createSpan({text:label});
      if(kbd)entry.createSpan({cls:'marimo-native-kbd',text:kbd});
      entry.onclick=event=>{event.stopPropagation();this.closeCellMenu();onClick();};
      return entry;
    };
    const separator=()=>menu.createDiv({cls:'marimo-native-cell-menu-separator'}).setAttribute('role','separator');
    // The language toggle mirrors the marimo editor's markdown/python switch.
    if(this.markdownMode.has(cellId)) {
      item('cell-to-code','braces',this.plugin.t('转换为代码单元格','Convert to code cell'),()=>this.convertMarkdownToCode(cellId));
      // The native editor toggles the literal between a plain string and an
      // f-string; the flag travels with the cell through the encode funnel.
      const fstring=this.markdownFStrings.has(cellId);
      item('toggle-f-string','braces',fstring?this.plugin.t('转为普通字符串','Use plain string'):this.plugin.t('转为 f-string','Use f-string'),()=>{
        if(fstring)this.markdownFStrings.delete(cellId);
        else this.markdownFStrings.add(cellId);
        // The preview source flips with the flag: a dynamic cell shows the
        // kernel output, a static one goes back to the local renderer.
        this.refreshMarkdownNow(cellId);
        // The stored code changes even though the visible text does not.
        this.markCellStale(cellId);
        this.dirty=true;
        this.updateStatus();
      });
    } else {
      item('cell-to-markdown','file-text',this.plugin.t('转换为 Markdown','Convert to markdown'),()=>this.convertCodeToMarkdown(cellId));
    }
    item('cell-split','split',this.plugin.t('拆分单元格','Split cell'),()=>void this.splitCellAt(cellId));
    item('cell-format','sparkles',this.plugin.t('格式化此单元格','Format cell'),()=>void this.formatCells(cellId));
    // marimo's Ctrl/Cmd-Shift-E: rewrite this cell from a prompt. Hidden until
    // a provider is set, like the generate entry in the insert menu.
    if(this.plugin.settings.aiBaseUrl&&this.plugin.settings.aiApiKey) {
      item('cell-ai','bot',this.plugin.t('AI 重构此单元格','Refactor with AI'),()=>this.promptRefactor(cellId),this.kbdLabel('Mod+Shift+E'));
    }
    item('cell-reference','link',this.plugin.t('复制单元格交互引用','Copy interactive cell reference'),()=>void copyReference(this.plugin,this.filename,this.readCells(),cellId));
    item('cell-name','tag',this.plugin.t('命名与引用','Name and references'),()=>{this.selectCell(cellId);this.tools('links');});
    item('cell-select','list-checks',this.multi.has(cellId)?this.plugin.t('移出多选','Deselect cell'):this.plugin.t('加入多选','Select for batch'),()=>this.toggleBatch(cellId,false));
    if(this.multi.size)item('batch','layers',this.plugin.t(`批量操作 (${this.multi.size})`,`Batch actions (${this.multi.size})`),()=>this.tools('batch'));
    item('cell-snapshot','camera',this.plugin.t('保存快照并复制嵌入链接','Save snapshot and copy embed'),()=>void this.captureSnapshot(cellId));
    item('cell-clear','eraser',this.plugin.t('清除输出','Clear output'),()=>this.clearCellOutput(cellId));
    separator();
    item('hide-code',config.hideCode?'eye':'eye-off',config.hideCode?this.plugin.t('显示代码','Show code'):this.plugin.t('隐藏代码','Hide code'),()=>void this.setCellConfig(cellId,{hideCode:!config.hideCode}));
    item('toggle-disabled','power',config.disabled?this.plugin.t('启用此单元格','Enable this cell'):this.plugin.t('禁用此单元格','Disable this cell'),()=>void this.setCellConfig(cellId,{disabled:!config.disabled}));
    item('toggle-expand',config.expandOutput?'minimize-2':'maximize-2',config.expandOutput?this.plugin.t('折叠输出','Collapse output'):this.plugin.t('展开输出','Expand output'),()=>void this.setCellConfig(cellId,{expandOutput:!config.expandOutput}));
    separator();
    item('cell-up','arrow-up',this.plugin.t('上移','Move up'),()=>this.shiftCell(cellId,-1),this.kbdLabel('Mod+Shift+9'));
    item('cell-down','arrow-down',this.plugin.t('下移','Move down'),()=>this.shiftCell(cellId,1),this.kbdLabel('Mod+Shift+0'));
    item('cell-top','arrow-up-to-line',this.plugin.t('移到最前','Send to top'),()=>this.moveCellEdge(cellId,'top'),this.kbdLabel('Mod+Shift+1'));
    item('cell-bottom','arrow-down-to-line',this.plugin.t('移到最后','Send to bottom'),()=>this.moveCellEdge(cellId,'bottom'),this.kbdLabel('Mod+Shift+2'));
    separator();
    // marimo's horizontal distribution: a cell may sit in any column.
    item('column-new','columns-2',this.plugin.t('移到新列','Move to a new column'),()=>{
      const max=this.cells.reduce((current,item)=>Math.max(current,readCellConfig(item.config).column??0),0);
      void this.setCellConfig(cellId,{column:max+1});
    });
    if(config.column!==null&&config.column>0) {
      item('column-main','columns-1',this.plugin.t('移回首列','Move to the first column'),()=>{
        void this.setCellConfig(cellId,{column:null});
      });
    }
    this.cellMenu=menu;
    this.placeFloatingMenu(menu);
    // A later interaction elsewhere closes it; this click is already finished.
    this.menuDismiss=(event:Event)=>{if(!menu.contains(event.target as Node))this.closeCellMenu();};
    document.addEventListener('pointerdown',this.menuDismiss,{capture:true});
    document.addEventListener('keydown',this.menuKey,{capture:true});
    // Scrolling the notebook would leave the floating menu behind its anchor.
    document.addEventListener('scroll',this.menuDismiss,{capture:true});
    // The button stays the visual anchor even when the row is scrolled.
    button.setAttribute('aria-expanded','true');
  }

  /**
   * A floating menu anchored to a button. It lives on the view root with
   * fixed positioning: cells and scroll containers clip `absolute` popovers,
   * which boxed the insert menu inside the cell frame.
   */
  private openFloatingMenu(anchor:HTMLElement): HTMLElement {
    const menu=this.contentEl.createDiv({cls:'marimo-native-cell-menu'});
    menu.dataset.anchor='1';
    this.menuAnchor=anchor;
    return menu;
  }

  /**
   * Right-align the open menu with its anchor and keep it inside the view
   * area — the window edge alone would let it slide under the host's right
   * sidebar. Called after the items are built, synchronously: a deferred
   * frame can be throttled in an unfocused window and leave the menu
   * invisible.
   *
   * The host may scale coordinates (interface zoom, transformed ancestors
   * bend `fixed` positioning), so after placing, the real rect is measured
   * and the delta corrected — twice is enough to converge.
   */
  private placeFloatingMenu(menu:HTMLElement): void {
    const anchor=this.menuAnchor;
    if(!anchor||!anchor.isConnected)return;
    const rect=anchor.getBoundingClientRect();
    const bounds=this.contentEl.getBoundingClientRect();
    const width=menu.offsetWidth;
    const height=menu.offsetHeight;
    let desiredTop=rect.bottom+4;
    if(desiredTop+height>window.innerHeight-8)desiredTop=Math.max(8,rect.top-height-4);
    let desiredLeft=rect.right-width;
    if(desiredLeft<bounds.left+8)desiredLeft=bounds.left+8;
    if(desiredLeft+width>bounds.right-8)desiredLeft=bounds.right-8-width;
    menu.style.top=`${desiredTop}px`;
    menu.style.left=`${desiredLeft}px`;
    for(let i=0;i<3;i+=1){
      const placed=menu.getBoundingClientRect();
      let dx=desiredLeft-placed.x;
      const dy=desiredTop-placed.y;
      // The rendered box can be wider than `offsetWidth` under host zoom.
      const overflow=placed.right-(bounds.right-8);
      if(overflow>0)dx-=overflow;
      if(Math.abs(dx)<1&&Math.abs(dy)<1)break;
      menu.style.left=`${parseFloat(menu.style.left)+dx}px`;
      menu.style.top=`${parseFloat(menu.style.top)+dy}px`;
    }
  }

  private async captureSnapshot(cellId:string):Promise<void> {
    const output=this.outputs.get(cellId);
    const position=this.cells.findIndex(cell=>cell.id===cellId)+1;
    if(!output||!position||this.busy||this.runPhase==='running'||this.hasStaleCells()||this.erroredCells.has(cellId)) {
      new Notice(this.plugin.t('请先运行已修改的单元格，等待执行成功。','Run pending cells and wait for a successful result.'));
      return;
    }
    try {
      const file=await saveSnapshot(this.app.vault,this.filename,position,output);
      try {
        const target=file.extension==='md'?`${file.basename}#^marimo-result`:file.name;
        await navigator.clipboard.writeText(`![[${target}]]`);
        new Notice(this.plugin.t('快照已保存，可粘贴到笔记中。','Snapshot saved. Paste the embed into a note.'));
      } catch {
        new Notice(this.plugin.t('复制失败，快照已保存到 ','Could not copy. Snapshot saved to ')+file.path);
      }
    } catch(error) {
      new Notice(this.plugin.t('无法保存快照，请检查输出和目录权限。','Cannot save snapshot. Check the output and folder permissions.')+' '+String(error));
    }
  }

  tools(tool:Tool='versions'):void {openWorkbench(this.plugin,this,tool);}
  private toggleBatch(id:string,range:boolean):void {
    const start=this.cells.findIndex(c=>c.id===this.selectedId),end=this.cells.findIndex(c=>c.id===id);
    if(range&&start>=0)for(const c of this.cells.slice(Math.min(start,end),Math.max(start,end)+1))this.multi.add(c.id);
    else if(this.multi.has(id))this.multi.delete(id);else this.multi.add(id);
    for(const [key,row] of this.rows)row.toggleClass('is-batch',this.multi.has(key));
  }
  chooseCells(ids:Set<string>):void {
    this.multi=new Set(ids);
    for(const [id,row] of this.rows)row.toggleClass('is-batch',ids.has(id));
    if(!ids.size){this.selectedId=null;this.selectedRow?.removeClass('is-selected');}
  }
  batchCells():Cell[]{return this.readCells().filter(c=>this.multi.size?this.multi.has(c.id):c.id===this.selectedId);}
  async batch(action:'up'|'down'|'copy'|'paste'|'clear'|'run'):Promise<void> {
    const selected=this.batchCells();
    if(action==='clear'){this.chooseCells(new Set());return;}
    if(action==='copy'){
      if(selected.length)await navigator.clipboard.writeText(JSON.stringify({marimoCells:selected.map(c=>c.code)}));return;
    }
    if(!this.canEditStructure())throw new Error(this.plugin.t('请先连接并等待运行结束','Connect and wait for the current run'));
    if(action==='run'){if(selected.length)await this.perform('run',selected);return;}
    if(action==='paste'){
      const text=await navigator.clipboard.readText();
      if(text.length>1000000)throw new Error('Clipboard too large');
      const codes=JSON.parse(text).marimoCells;
      if(!Array.isArray(codes)||!codes.length||codes.length>100||!codes.every(c=>typeof c==='string'))throw new Error('Expected copied marimo cells');
      const all=this.readCells(),at=all.findIndex(c=>c.id===this.selectedId);
      all.splice(at<0?all.length:at+1,0,...codes.map(code=>({id:'paste-'+crypto.randomUUID(),code})));
      await this.restoreVersion(all);return;
    }
    this.cells=batchMove(this.readCells(),new Set(selected.map(c=>c.id)),action==='up'?-1:1);
    this.markStructuralChange();this.reflowColumns();this.updateControls();this.refreshOutline();
  }
  async restoreVersion(target:Cell[]):Promise<void>{
    if(!target.length||!this.canEditStructure()||!this.backend)throw new Error(this.plugin.t('请先连接内核','Connect a kernel first'));
    this.plugin.library.checkpoint(this.filename,this.readCells(),this.plugin.t('恢复前','Before restore'));
    const backend=this.backend,operation=++this.operation;this.busy=true;this.updateControls();
    try{
      const previous=new Map(this.cells.map(c=>[c.id,readCellConfig(c.config)]));
      const resolved=await this.adoptCells(backend,target);
      for(const [i,cell] of resolved.entries()){
        const config=readCellConfig(target[i].config);
        if(JSON.stringify(previous.get(cell.id)??readCellConfig(undefined))!==JSON.stringify(config))await backend.request('config',{cellId:cell.id,config:wireConfig(config)});
        cell.config=config;
      }
      if(this.backend!==backend||this.operation!==operation)return;
      this.cells=resolved;this.markStructuralChange();this.renderCells();
      for(const cell of this.cells)this.markCellStale(cell.id);
      this.persistDraft();this.showNotice(this.plugin.t('已载入草稿，请检查后运行并保存。','Draft loaded. Review before running and saving.'),'info');
    }catch(error){this.structureFailed(backend,operation,error);throw error;}
    finally{if(operation===this.operation){this.busy=false;this.updateControls();}}
  }
  async inspectValue(name:string,help=false):Promise<{type?:string;data?:unknown;doc?:string;signature?:string}>{
    const backend=this.backend;
    if(!backend||!this.canEditStructure()||this.runPhase==='running')throw new Error(this.plugin.t('请先成功运行 Notebook','Run the notebook first'));
    this.busy=true;this.updateControls();
    try{
      const result=await backend.request('inspect',{name,help});
      if(!result.returnValue||this.backend!==backend)throw new Error('No value');
      return result.returnValue as {type:string;data?:unknown;signature?:string;doc?:string};
    }finally{if(this.backend===backend){this.busy=false;this.updateControls();}}
  }
  private async helpAt(id:string):Promise<void>{
    const state=this.editors.get(id)?.view.state;if(!state)return;
    const name=callAt(state.sliceDoc(0,state.selection.main.head));if(!name)return;
    try{
      const result=await this.inspectValue(name,true);
      const dialog=new Modal(this.app);dialog.titleEl.setText(name+' · '+result.type);
      dialog.contentEl.createEl('pre',{cls:'marimo-doc',text:name+(result.signature??'')+'\n\n'+(result.doc??'')});dialog.open();
    }catch(error){new Notice(String(error));}
  }
  private scheduleDiagnostic(id:string,code:string):void {
    window.clearTimeout(this.diagnostics.get(id));
    const row=this.rowFor(id);row?.querySelector('.marimo-diagnostic')?.remove();
    if(!row||!code.trim()||code.length>200000)return;
    const timer=window.setTimeout(async()=>{
      const issue=await diagnose(this.plugin.getPythonPath(),code).catch(()=>null);
      if(this.diagnostics.get(id)!==timer||!issue||this.rowFor(id)!==row||this.cellSource(id)!==code)return;
      this.issueAt(id,issue.line,issue.column,issue.message);
    },600);this.diagnostics.set(id,timer);
  }
  private issueAt(id:string,line:number,column:number,message:string):void {
    const row=this.rowFor(id);if(!row)return;
    row.querySelector('.marimo-diagnostic')?.remove();
    const button=row.querySelector<HTMLElement>('.marimo-native-cell-content')?.createEl('button',{cls:'marimo-diagnostic',text:`${line}:${column} · ${message}`});
    if(button)button.onclick=()=>{
      this.revealCell(id);row.removeClass('is-code-hidden');const editor=this.editors.get(id)?.view;if(!editor)return;
      const target=editor.state.doc.line(Math.max(1,Math.min(line,editor.state.doc.lines)));
      editor.dispatch({selection:{anchor:Math.min(target.to,target.from+Math.max(0,column-1)),head:target.to},scrollIntoView:true});editor.focus();
    };
  }

  private closeCellMenu(): void {
    if(this.menuDismiss){
      document.removeEventListener('pointerdown',this.menuDismiss,{capture:true});
      document.removeEventListener('scroll',this.menuDismiss,{capture:true});
      this.menuDismiss=null;
    }
    document.removeEventListener('keydown',this.menuKey,{capture:true});
    this.contentEl.querySelectorAll<HTMLElement>('[data-action="cell-config"][aria-expanded="true"]').forEach(button=>button.setAttribute('aria-expanded','false'));
    this.cellMenu?.remove();
    this.cellMenu=null;
    this.menuAnchor=null;
  }

  private menuKey=(event:KeyboardEvent):void => {
    if(event.key==='Escape'){event.stopPropagation();this.closeCellMenu();}
  };

  private cellAction(parent:HTMLElement, action:string, icon:string, label:string, onClick:(event:MouseEvent)=>void):HTMLButtonElement {
    const button=parent.createEl('button',{cls:'marimo-native-cell-action'});
    button.dataset.action=action;
    button.setAttr('aria-label',label);
    button.setAttr('title',label);
    setIcon(button,icon);
    button.onclick=event=>{event.stopPropagation();onClick(event);};
    return button;
  }

  private selectCell(id:string, force=false): void {
    if(this.selectedId===id && !force) return;
    this.selectedId=id;
    this.selectedRow?.removeClass('is-selected');
    this.selectedRow=this.rowFor(id);
    this.selectedRow?.addClass('is-selected');
    // Dock panels (outline/dependencies) follow the selection without a full
    // re-render: they listen for this event and toggle highlight classes.
    this.app.workspace.trigger('marimo-selection-changed',id);
  }

  // ------------------------------------------------------- cell structure

  /** Structural edits own the session like a run does: one operation at a time. */
  private canEditStructure():boolean {
    return !!this.backend && !this.busy && !this.closed && !this.connecting && !this.stopping;
  }
  private markStructuralChange():void {
    this.session?.live.detach();
    this.dirty=true;
    if(this.runPhase!=='none')this.changedSinceRun=true;
  }

  /**
   * Arrange rows into columns without rebuilding them: moving DOM nodes keeps
   * editors, outputs and scroll position. A notebook without column configs
   * keeps the flat layout, so nothing changes visually until a cell moves.
   */
  private reflowColumns():void {
    if(this.closed||!this.body)return;
    const max=this.cells.reduce((current,item)=>Math.max(current,readCellConfig(item.config).column??0),0);
    this.body.querySelectorAll(':scope > .marimo-native-columns').forEach(el=>el.remove());
    if(max===0) {
      for(const cell of this.cells) {
        const row=this.rowFor(cell.id);
        if(row)this.body.appendChild(row);
      }
      return;
    }
    const wrapper=this.body.createDiv({cls:'marimo-native-columns'});
    const columns:HTMLElement[]=[];
    for(let index=0;index<=max;index++)columns.push(wrapper.createDiv({cls:'marimo-native-column'}));
    for(const cell of this.cells) {
      const column=readCellConfig(cell.config).column??0;
      const row=this.rowFor(cell.id);
      if(row)columns[Math.min(column,max)].appendChild(row);
    }
  }
  private structureFailed(backend:Backend, operation:number, error:unknown):void {
    if(!shouldApplyResult({backend,operation},{backend:this.backend,operation:this.operation}))return;
    if(!this.closed){this.disconnect();this.showNotice(String(error),'error');new Notice(String(error));}
  }

  /** Insert an empty cell after `afterId`; with no selection it goes last. */
  private async insertAfter(afterId:string|null, kind:CellKind='python'):Promise<string|null> {
    const backend=this.backend;
    if(!backend||!this.canEditStructure())return null;
    const operation=++this.operation;
    this.busy=true;this.updateControls();
    try {
      const created=await backend.request('create');
      if(!shouldApplyResult({backend,operation},{backend:this.backend,operation:this.operation}))return null;
      const id=created.cellId;
      if(!id)throw new Error(this.plugin.t('适配层未返回单元格标识','The adapter did not return a cell id'));
      const cells=this.readCells();
      const at=afterId===null?-1:cells.findIndex(cell=>cell.id===afterId);
      const index=at<0?cells.length:at+1;
      this.markStructuralChange();
      // A typed row is born with its template: rendering from the real code
      // lets every markdown affordance (formatting toolbar, preview click,
      // double-click edit, focus-out collapse) attach on the first paint,
      // exactly like a cell loaded from the file. Rendering an empty row and
      // typing the template in later used to leave the row without any of
      // those handlers — a new markdown cell could not be clicked into edit.
      const template=cellTemplate(kind);
      this.cells=insertCell(cells,{id,code:kind==='markdown'?encodeMarkdownCell(template):template},index);
      // Only the new row is built: re-rendering every cell would throw away the
      // outputs the kernel already produced for the others.
      const row=this.renderCell(this.cells[index],false);
      const anchor=afterId===null?null:this.body.querySelector<HTMLElement>(`.marimo-native-cell[data-cell-id="${CSS.escape(afterId)}"]`);
      if(anchor)anchor.after(row);
      this.selectedId=id;
      this.selectCell(id,true);
      this.updateControls();
      this.reflowColumns();
      // A markdown row folds its source: open it so the caret lands in the
      // editor and the user can type right away.
      if(kind==='markdown')this.openMarkdownSource(id);
      this.wake(id);this.editors.get(id)?.view.focus();
      this.refreshOutline();
      return id;
    } catch(error) {
      this.structureFailed(backend,operation,error);
      return null;
    } finally {
      if(operation===this.operation){this.busy=false;if(!this.closed)this.updateControls();}
    }
  }

  /**
   * The native editor's creation bar: a new cell can start as Python,
   * Markdown, or SQL. Anchored to whichever "+" opened it.
   */
  private toggleInsertMenu(button:HTMLElement, afterId:string|null): void {
    if(this.cellMenu?.dataset.insertFor){this.closeCellMenu();return;}
    this.closeCellMenu();
    const menu=this.openFloatingMenu(button);
    menu.dataset.insertFor='1';
    menu.setAttribute('role','menu');
    menu.setAttribute('aria-label',this.plugin.t('插入单元格','Insert cell'));
    const item=(icon:string,label:string,kind:CellKind) => {
      const entry=menu.createEl('button',{cls:'marimo-native-cell-menu-item'});
      entry.dataset.menuAction='insert-'+kind;
      entry.setAttribute('role','menuitem');
      setIcon(entry,icon);
      entry.createSpan({text:label});
      entry.onclick=event=>{event.stopPropagation();this.closeCellMenu();void this.insertAfter(afterId,kind);};
    };
    item('file-code',this.plugin.t('Python 单元格','Python cell'),'python');
    item('file-text',this.plugin.t('Markdown 单元格','Markdown cell'),'markdown');
    item('database',this.plugin.t('SQL 单元格','SQL cell'),'sql');
    if(this.plugin.settings.aiBaseUrl&&this.plugin.settings.aiApiKey) {
      const ai=menu.createEl('button',{cls:'marimo-native-cell-menu-item'});
      ai.dataset.menuAction='insert-ai';
      ai.setAttribute('role','menuitem');
      setIcon(ai,'sparkles');
      ai.createSpan({text:this.plugin.t('AI 生成单元格','Generate with AI')});
      ai.onclick=event=>{event.stopPropagation();this.closeCellMenu();this.promptAI(afterId);};
    }
    this.cellMenu=menu;
    this.placeFloatingMenu(menu);
    this.menuDismiss=(event:Event)=>{if(!menu.contains(event.target as Node))this.closeCellMenu();};
    document.addEventListener('pointerdown',this.menuDismiss,{capture:true});
    document.addEventListener('keydown',this.menuKey,{capture:true});
    document.addEventListener('scroll',this.menuDismiss,{capture:true});
  }

  /**
   * The toolbar's AI entry, kept visible whether or not a provider is set:
   * an entry that silently disappears is indistinguishable from a missing
   * feature. Without a key it points at the settings instead.
   */
  startAI(): void {
    if(!this.plugin.settings.aiBaseUrl||!this.plugin.settings.aiApiKey) {
      new Notice(this.plugin.t(
        '尚未配置 AI 端点与密钥：设置 → Marimo Notebook → AI。',
        'No AI endpoint or key yet: Settings → Marimo Notebook → AI.'));
      return;
    }
    this.promptAI(this.selectedId);
  }

  /**
   * Escape hatch: open the same notebook in the native marimo editor. Everything
   * this frontend does not reimplement (chat panel, package installs, AI provider
   * settings, copilot) stays reachable there.
   */
  async openInBrowser(): Promise<void> {
    if(!this.backend) {
      new Notice(this.plugin.t('请先连接，再在浏览器打开原生编辑器。','Connect first, then open the native editor in a browser.'));
      return;
    }
    try {
      // The browser reads the file, not this view's in-memory editor state.
      if(this.notebookReady) await this.perform('save',this.readCells());
      const opened=await this.backend.openInBrowser();
      new Notice(opened
        ? this.plugin.t('已在浏览器打开原生编辑器。两边写同一个文件，请勿同时编辑，后保存的一方会覆盖对方。','Opened the native editor. Both sides write the same file; do not edit in both at once — the later save wins.')
        : this.plugin.t('没能启动浏览器，请检查系统默认浏览器设置。','Could not launch a browser; check your default browser.'));
    } catch(error) {
      new Notice(String(error));
    }
  }

  /** The creation bar's GENERATE WITH AI: describe a cell, get a cell. */
  private promptAI(afterId:string|null): void {
    const modal=new Modal(this.app);
    modal.contentEl.addClass('marimo-ai-prompt');
    modal.contentEl.createDiv({cls:'marimo-ai-hint',text:this.plugin.t('描述你要的单元格，将生成一个 Python 单元格并运行。','Describe the cell you want; one Python cell is generated and run.')});
    const input=modal.contentEl.createEl('textarea');
    input.placeholder=this.plugin.t('例如：一个滑块控制正弦波频率的图表','e.g. a slider that controls the frequency of a sine plot');
    const actions=modal.contentEl.createDiv({cls:'marimo-ai-actions'});
    const go=actions.createEl('button',{text:this.plugin.t('生成','Generate'),cls:'mod-cta'});
    go.onclick=()=>{
      const prompt=input.value.trim();
      if(!prompt)return;
      modal.close();
      void this.generateWithAI(afterId,prompt);
    };
    input.addEventListener('keydown',event=>{
      if(event.key==='Enter'&&(event.ctrlKey||event.metaKey))go.click();
    });
    modal.open();
    input.focus();
  }

  /**
   * What the model sees: the other cells' source plus the variables currently
   * in memory (name, type, value preview), so it can reuse existing data.
   * The chat panel reuses it for every turn.
   */
  aiContext(excludeCellId?: string): AIContext {
    // Focus on the target cell and whatever shares its variables; a full
    // notebook dump wastes the prompt on cells the model cannot use.
    const focusId=excludeCellId??this.selectedId??null;
    const relatedIds=new Set<string>();
    if(focusId) {
      const deps=this.currentCellDeps();
      const target=deps.get(focusId);
      if(target) {
        const shared=new Set([...target.outputs,...target.inputs]);
        for(const [cellId,entry] of deps) {
          if(cellId===focusId)continue;
          if(entry.outputs.some(name=>shared.has(name))||entry.inputs.some(name=>shared.has(name)))relatedIds.add(cellId);
        }
      }
    }
    const cells=this.cells.map(cell=>({id:cell.id,code:this.cellSource(cell.id)}));
    const code=renderFocusedContext(cells,focusId,relatedIds);
    return {code,variables:this.currentVariables().map(({name,datatype,value})=>({name,datatype,value}))};
  }

  /**
   * One ghost-text request. Suggestions are best-effort: any error resolves
   * to no suggestion rather than a notice.
   */
  private async fetchInline(prefix: string, suffix: string): Promise<string|null> {
    const settings=this.plugin.settings;
    try {
      return await fetchInlineCompletion(
        {baseUrl:settings.aiBaseUrl,apiKey:settings.aiApiKey,model:settings.aiModel||'gpt-4o-mini'},
        prefix,suffix);
    } catch {
      return null;
    }
  }

  /** Create the cell, ask the configured endpoint, fill and run it. */
  async generateWithAI(afterId:string|null, prompt:string): Promise<void> {
    const settings=this.plugin.settings;
    if(!settings.aiBaseUrl||!settings.aiApiKey) {
      new Notice(this.plugin.t('请先在设置中配置 AI 端点与密钥。','Configure an AI endpoint and key in the settings first.'));
      return;
    }
    const id=await this.insertAfter(afterId,'python');
    if(!id)return;
    const editor=this.editors.get(id)?.view;
    if(!editor)return;
    const notice=new Notice(this.plugin.t('AI 生成中…','Generating with AI…'),0);
    try {
      const context=this.aiContext(id);
      // The answer streams into the editor as it arrives; the complete,
      // fence-stripped code replaces the raw stream once it is all here.
      let streamed='';
      const code=await generateCellCode(
        {baseUrl:settings.aiBaseUrl,apiKey:settings.aiApiKey,model:settings.aiModel||'gpt-4o-mini'},
        prompt,context,{
          onDelta:chunk=>{
            streamed+=chunk;
            editor.dispatch({changes:{from:0,to:editor.state.doc.length,insert:streamed}});
          },
        });
      editor.dispatch({changes:{from:0,to:editor.state.doc.length,insert:code}});
      notice.hide();
      await this.runCell(id);
    } catch(error) {
      notice.hide();
      // A half-written stream must not pass for a finished cell.
      editor.dispatch({changes:{from:0,to:editor.state.doc.length,insert:''}});
      new Notice(String(error));
    }
  }

  /** The cell menu's "Refactor with AI": describe the change, keep the cell. */
  promptRefactor(cellId:string): void {
    if(!this.plugin.settings.aiBaseUrl||!this.plugin.settings.aiApiKey) {
      new Notice(this.plugin.t('尚未配置 AI 端点与密钥：设置 → Marimo Notebook → AI。','No AI endpoint or key yet: Settings → Marimo Notebook → AI.'));
      return;
    }
    const modal=new Modal(this.app);
    modal.contentEl.addClass('marimo-ai-prompt');
    modal.contentEl.createDiv({cls:'marimo-ai-hint',text:this.plugin.t('描述要如何改写这个单元格，AI 将替换它的代码并重新运行。','Describe how to rewrite this cell; its code is replaced and rerun.')});
    const input=modal.contentEl.createEl('textarea');
    input.placeholder=this.plugin.t('例如：加上输入校验，负数时报错','e.g. add input validation that raises on negatives');
    const actions=modal.contentEl.createDiv({cls:'marimo-ai-actions'});
    const go=actions.createEl('button',{text:this.plugin.t('改写','Rewrite'),cls:'mod-cta'});
    go.onclick=()=>{
      const instruction=input.value.trim();
      if(!instruction)return;
      modal.close();
      void this.refactorWithAI(cellId,instruction);
    };
    input.addEventListener('keydown',event=>{
      if(event.key==='Enter'&&(event.ctrlKey||event.metaKey))go.click();
    });
    modal.open();
    input.focus();
  }

  /** Replace one cell's code with the model's rewrite and rerun it. */
  async refactorWithAI(cellId:string, instruction:string): Promise<void> {
    const settings=this.plugin.settings;
    if(!settings.aiBaseUrl||!settings.aiApiKey) return;
    const editor=this.editors.get(cellId)?.view;
    if(!editor)return;
    const original=editor.state.doc.toString();
    const notice=new Notice(this.plugin.t('AI 改写中…','Rewriting with AI…'),0);
    try {
      const context=this.aiContext(cellId);
      let streamed='';
      const code=await refactorCellCode(
        {baseUrl:settings.aiBaseUrl,apiKey:settings.aiApiKey,model:settings.aiModel||'gpt-4o-mini'},
        instruction,original,context,{
          onDelta:chunk=>{
            streamed+=chunk;
            editor.dispatch({changes:{from:0,to:editor.state.doc.length,insert:streamed}});
          },
        });
      editor.dispatch({changes:{from:0,to:editor.state.doc.length,insert:code}});
      notice.hide();
      await this.runCell(cellId);
    } catch(error) {
      notice.hide();
      editor.dispatch({changes:{from:0,to:editor.state.doc.length,insert:original}});
      new Notice(String(error));
    }
  }

  /** The outline lives in Obsidian's right dock; notify it of any change. */
  private refreshOutline(): void {
    if(this.closed)return;
    this.app.workspace.trigger('marimo-outline-changed',this);
  }

  /** Headings across all cells, markdown cells in source or rendered mode. */
  currentOutline(): {level:number;text:string;cellId:string}[] {
    const entries: {level:number;text:string;cellId:string}[]=[];
    for(const cell of this.cells) {
      const editor=this.editors.get(cell.id);
      const doc=editor?editor.view.state.doc.toString():cell.code;
      const markdown=this.markdownMode.has(cell.id)?doc:parseMarkdownCell(doc)?.markdown??null;
      if(!markdown)continue;
      for(const entry of outlineEntries(markdown)) entries.push({...entry,cellId:cell.id});
    }
    return entries;
  }

  /** Jump from the sidebar outline (or rail) to a cell and select it. */
  revealCell(cellId:string): void {
    this.flushPreviewQueue(cellId);
    this.wake(cellId);
    const row=this.rowFor(cellId);
    if(!row)return;
    row.scrollIntoView({block:'nearest',behavior:'instant'});
    this.selectCell(cellId);
  }

  navigateCell(step:1|-1,checking:boolean):boolean {
    const id=adjacent(this.cells,this.selectedId,step);
    if(!id||this.closed||!this.notebookReady)return false;
    if(!checking){
      this.revealCell(id);
      const editor=this.editors.get(id)?.view;
      if(editor?.dom.getClientRects().length)editor.focus();
      else this.rowFor(id)?.focus({preventScroll:true});
    }
    return true;
  }

  knowledgeAction(action:'companion'|'backlinks'|'copy-reference',checking:boolean):boolean {
    if(!this.notebookReady||this.closed||(action==='copy-reference'&&!this.selectedId))return false;
    if(checking)return true;
    if(action==='backlinks')showBacklinks(this.plugin,this.filename);
    else if(action==='companion')void openCompanion(this.plugin,this.filename,this.readCells());
    else if(this.selectedId)void copyReference(this.plugin,this.filename,this.readCells(),this.selectedId);
    return true;
  }

  revealReference(key:string):boolean {
    const id=resolveCell(this.readCells(),key);
    if(!id)return false;
    this.revealCell(id);return true;
  }

  canShare():boolean {
    return !!this.backend&&!this.closed&&!this.stopping&&!this.connecting&&!this.busy&&
      this.runPhase==='finished'&&!this.hasStaleCells();
  }

  syncControl(id:string,value:number):void {MarimoView.syncSlider(this.body,id,value);}
  static syncSlider(root:HTMLElement,objectId:string,value:number):void {
    const selector=`.marimo-native-widget[data-kind="slider"][data-object-id="${CSS.escape(objectId)}"]`;
    for(const widget of Array.from(root.querySelectorAll(selector))){
      const range=widget.querySelector<HTMLInputElement>('input[type=range]');
      if(!range)continue;
      range.value=String(value);
      widget.querySelector('.marimo-native-widget-value')?.setText(range.value);
    }
  }


  /**
   * The chat panel's "insert as cell": append the code at the end of the
   * notebook and run it, like the native panel's insert button does.
   */
  async insertGeneratedCell(code:string,run=true): Promise<void> {
    const id=await this.insertAfter(null,'python');
    if(!id)return;
    const editor=this.editors.get(id)?.view;
    if(!editor)return;
    editor.dispatch({changes:{from:0,to:editor.state.doc.length,insert:code}});
    if(run)await this.runCell(id);
  }

  // ---------------------------------------------------------- fullscreen output

  /** Expand one cell's output over a dimmed, centered overlay; Esc exits. */
  toggleOutputFullscreen(output:HTMLElement): void {
    if(this.fullscreenReturn) {this.exitOutputFullscreen();return;}
    if(!output.parentNode)return;
    this.fullscreenReturn={el:output,parent:output.parentNode,next:output.nextSibling};
    const overlay=document.body.createDiv('marimo-native-output-overlay');
    const close=overlay.createEl('button',{cls:'marimo-native-output-close clickable-icon'});
    close.setAttr('aria-label',this.plugin.t('关闭全屏输出','Close fullscreen output'));
    close.setAttr('title',this.plugin.t('关闭全屏输出 (Esc)','Close fullscreen output (Esc)'));
    setIcon(close,'x');
    const stage=overlay.createDiv('marimo-native-output-stage');
    stage.appendChild(output);
    output.addClass('is-fullscreen');
    overlay.addEventListener('mousedown',event=>{if(event.target===overlay)this.exitOutputFullscreen();});
    close.addEventListener('click',()=>this.exitOutputFullscreen());
    this.fullscreenOverlay=overlay;
    this.fullscreenEsc=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault();this.exitOutputFullscreen();}
    };
    document.addEventListener('keydown',this.fullscreenEsc,true);
  }

  /** Put the output back exactly where the cell keeps it. */
  exitOutputFullscreen(): void {
    const saved=this.fullscreenReturn;
    if(!saved)return;
    this.fullscreenReturn=null;
    saved.el.removeClass('is-fullscreen');
    if(saved.parent.isConnected)saved.parent.insertBefore(saved.el,saved.next);
    else saved.el.remove();
    this.fullscreenOverlay?.remove();
    this.fullscreenOverlay=null;
    if(this.fullscreenEsc){document.removeEventListener('keydown',this.fullscreenEsc,true);this.fullscreenEsc=null;}
  }

  /**
   * The whole notebook over the whole screen: a presentation mode for the
   * view itself. Esc (browser-native) leaves it.
   */
  toggleViewFullscreen(): void {
    const el=this.containerEl;
    if(document.fullscreenElement){void document.exitFullscreen();return;}
    void el.requestFullscreen?.().catch(()=>new Notice(this.plugin.t('无法进入全屏。','Fullscreen is unavailable.')));
  }

  // ------------------------------------------------------------- variables panel

  private publishVariables(): void {
    if(this.closed)return;
    this.app.workspace.trigger('marimo-variables-changed',this);
  }

  /** Declarations joined with live value previews, in declaration order. */
  currentVariables(): {name:string;datatype:string|null;value:string|null;declaredBy:string[]}[] {
    return this.variableDecls.map(entry=>{
      const value=this.variableValues.get(entry.name);
      return {name:entry.name,datatype:value?.datatype??null,value:value?.value??null,declaredBy:entry.declared_by??[]};
    });
  }

  currentDatasets(): {name:string;source:string;numRows:number|null;numColumns:number|null;variableName:string|null;columns:{name:string;type:string}[]}[] {
    return this.datasets;
  }

  /**
   * Dataflow edges from the kernel's variables broadcast: which names each
   * cell defines (outputs) and reads (inputs). Empty until a run happens.
   */
  currentCellDeps(): Map<string,{outputs:string[];inputs:string[]}> {
    const deps=new Map<string,{outputs:string[];inputs:string[]}>();
    for(const cell of this.cells)deps.set(cell.id,{outputs:[],inputs:[]});
    for(const entry of this.variableDecls) {
      for(const id of entry.declared_by)deps.get(id)?.outputs.push(entry.name);
      for(const id of entry.used_by)deps.get(id)?.inputs.push(entry.name);
    }
    return deps;
  }

  /** The cell's source as shown in the editor (or stored), for sidebar labels. */
  cellSource(cellId:string): string {
    return (this.editors.get(cellId)?.view.state??this.suspended.get(cellId)?.state)?.doc.toString()??this.cells.find(cell=>cell.id===cellId)?.code??'';
  }

  getSelectedCellId(): string|null {return this.selectedId;}

  /** Whether the cell renders as markdown (drives the minimap's color). */
  isMarkdownCell(cellId:string): boolean {return this.markdownMode.has(cellId);}

  /** Whether the cell's latest run raised (drives the minimap's red block). */
  hasCellError(cellId:string): boolean {return this.erroredCells.has(cellId);}

  /** Outline follows markdown edits, debounced like the preview repaint. */
  private scheduleOutlineRefresh(): void {
    if(this.outlineTimer)clearTimeout(this.outlineTimer);
    this.outlineTimer=setTimeout(()=>{this.outlineTimer=null;this.refreshOutline();},300);
  }
  private async deleteCell(cellId:string):Promise<void> {
    const backend=this.backend;
    // A notebook keeps at least one cell: an empty app cannot be saved.
    if(!backend||!this.canEditStructure()||this.cells.length<=1)return;
    const operation=++this.operation;
    this.busy=true;this.updateControls();
    try {
      await backend.request('delete',{cellId});
      if(!shouldApplyResult({backend,operation},{backend:this.backend,operation:this.operation}))return;
      const cells=this.readCells();
      const index=cells.findIndex(cell=>cell.id===cellId);
      if(index<0)return;
      this.markStructuralChange();
      this.cells=removeCell(cells,cellId);
      this.dropRow(cellId);
      const neighbour=this.cells[Math.min(index,this.cells.length-1)];
      this.selectedId=neighbour?.id??null;
      if(this.selectedId)this.selectCell(this.selectedId,true);
      this.updateControls();
      this.reflowColumns();
      this.refreshOutline();
    } catch(error) {
      this.structureFailed(backend,operation,error);
    } finally {
      if(operation===this.operation){this.busy=false;if(!this.closed)this.updateControls();}
    }
  }

  private dropRow(cellId:string):void {
    this.suspended.delete(cellId);
    const row=this.rows.get(cellId);if(row)this.viewport?.unobserve(row);
    this.session?.live.clear(cellId);
    this.editors.get(cellId)?.view.destroy();
    this.editors.delete(cellId);
    this.outputs.delete(cellId);
    this.rows.get(cellId)?.remove();this.rows.delete(cellId);
  }

  private rowFor(cellId:string):HTMLElement|null {
    return this.rows.get(cellId)??null;
  }

  /** Reordering is local: only the save request decides the file order. */
  private shiftCell(cellId:string, delta:number):void {
    if(!this.canEditStructure())return;
    const cells=this.readCells();
    const from=cells.findIndex(cell=>cell.id===cellId);
    const next=moveCell(cells,from,from+delta);
    if(next.every((cell,index)=>cell.id===cells[index].id))return;
    // The model order is authoritative; the DOM follows via reflow, which
    // also keeps multi-column layouts correct.
    this.cells=next;
    this.markStructuralChange();
    this.reflowColumns();
    this.selectedId=cellId;
    this.selectCell(cellId,true);
    this.updateControls();
    this.editors.get(cellId)?.view.focus();
  }

  /**
   * Drag a cell by its grip handle. The drop line is a real element inserted
   * between rows — layout-driven placement, immune to zoom/transform bending
   * that breaks fixed-coordinate math. The move applies on pointer-up.
   */
  private startCellDrag(event: PointerEvent, cellId: string): void {
    if(!this.canEditStructure()||this.cells.length<2)return;
    const handle=event.currentTarget as HTMLElement;
    const row=this.rowFor(cellId);
    if(!row||event.button!==0)return;
    event.preventDefault();
    const startY=event.clientY;
    let active=false;
    let line: HTMLElement|null=null;
    let rowsBefore=0;
    const otherRows=(): HTMLElement[] =>
      [...this.body.querySelectorAll<HTMLElement>('.marimo-native-cell')].filter(item=>item!==row);
    const place=(clientY:number):number=>{
      if(!line) {
        line=document.createElement('div');
        line.className='marimo-drag-line';
      }
      const rows=otherRows();
      let anchor: HTMLElement|null=null;
      let before=0;
      for(const item of rows) {
        const rect=item.getBoundingClientRect();
        if(clientY<rect.top+rect.height/2) {anchor=item;break;}
        before++;
      }
      if(anchor)anchor.parentElement!.insertBefore(line,anchor);
      else if(rows.length)rows[rows.length-1]!.parentElement!.insertBefore(line,rows[rows.length-1]!.nextSibling);
      else this.body.appendChild(line);
      return before;
    };
    const move=(moveEvent: PointerEvent)=>{
      if(!active) {
        if(Math.abs(moveEvent.clientY-startY)<4)return;
        active=true;
        row.addClass('is-dragging');
        document.body.addClass('marimo-cell-dragging');
      }
      rowsBefore=place(moveEvent.clientY);
    };
    const end=(upEvent: PointerEvent)=>{
      window.removeEventListener('pointermove',move);
      window.removeEventListener('pointerup',end);
      row.removeClass('is-dragging');
      document.body.removeClass('marimo-cell-dragging');
      line?.remove();
      line=null;
      if(!active)return;
      const from=this.cells.findIndex(cell=>cell.id===cellId);
      const to=dragTargetIndex(rowsBefore,this.cells.length);
      if(to===from)return;
      const cells=this.readCells();
      const next=moveCell(cells,from,to);
      if(next.every((cell,index)=>cell.id===cells[index].id))return;
      this.cells=next;
      this.markStructuralChange();
      this.reflowColumns();
      this.selectedId=cellId;
      this.selectCell(cellId,true);
      this.updateControls();
    };
    window.addEventListener('pointermove',move);
    window.addEventListener('pointerup',end);
  }

  /** Jump the cell to the first or last slot; a one-cell notebook is a no-op. */
  private moveCellEdge(cellId:string, edge:'top'|'bottom'):void {
    if(!this.canEditStructure())return;
    const cells=this.readCells();
    const from=cells.findIndex(cell=>cell.id===cellId);
    const target=edge==='top'?0:cells.length-1;
    const next=moveCell(cells,from,target);
    if(next.every((cell,index)=>cell.id===cells[index].id))return;
    this.cells=next;
    this.markStructuralChange();
    this.reflowColumns();
    const row=this.rowFor(cellId);
    this.selectedId=cellId;
    this.selectCell(cellId,true);
    this.updateControls();
    row?.scrollIntoView({block:'nearest'});
    this.editors.get(cellId)?.view.focus();
  }

  /** Drop a cell's display and console output; the code and status stay. */
  private clearCellOutput(cellId:string):void {
    this.session?.live.clear(cellId);
    const output=this.outputs.get(cellId);
    if(!output)return;
    output.querySelector<HTMLElement>('.marimo-native-display')?.empty();
    output.querySelector<HTMLElement>('.marimo-native-console')?.empty();
    this.syncOutputState(output);
    this.updateStatus();
  }

  /** Break the cell at the caret: the text after it moves into a new cell. */
  private async splitCellAt(cellId:string):Promise<void> {
    const backend=this.backend;
    const editor=this.editors.get(cellId);
    if(!backend||!this.canEditStructure()||!editor)return;
    const doc=editor.view.state.doc.toString();
    const {before,after}=splitCellCode(doc,editor.view.state.selection.main.head);
    const operation=++this.operation;
    this.busy=true;this.updateControls();
    try {
      const created=await backend.request('create');
      if(!shouldApplyResult({backend,operation},{backend:this.backend,operation:this.operation}))return;
      const id=created.cellId;
      if(!id)throw new Error(this.plugin.t('适配层未返回单元格标识','The adapter did not return a cell id'));
      const cells=this.readCells();
      const at=cells.findIndex(cell=>cell.id===cellId);
      this.markStructuralChange();
      // A markdown cell splits its bare text; the new lower half must carry
      // the `mo.md(...)` wrapper so the file and kernel see valid Python.
      const lower=this.markdownMode.has(cellId)?encodeMarkdownCell(after):after;
      this.cells=insertCell(cells,{id,code:lower},at+1);
      const row=this.renderCell(this.cells[at+1],false);
      const anchor=this.rowFor(cellId);
      if(anchor)anchor.after(row);
      // The upper half stays in the original cell; this marks it stale and
      // repaints its markdown preview when it still is one.
      editor.view.dispatch({changes:{from:0,to:doc.length,insert:before}});
      this.updateControls();
      this.reflowColumns();
      this.editors.get(id)?.view.focus();
    } catch(error) {
      this.structureFailed(backend,operation,error);
    } finally {
      if(operation===this.operation){this.busy=false;if(!this.closed)this.updateControls();}
    }
  }

  /** Shortcuts are shown the way the platform writes them. */
  private kbdLabel(keys:string):string {
    return Platform.isMacOS
      ? keys.replace(/Mod/g,'⌘').replace(/Shift/g,'⇧').replace(/\+/g,'')
      : keys.replace(/Mod/g,'Ctrl').replace(/Shift/g,'Shift');
  }

  // ------------------------------------------------- running & cell config

  private runCell(cellId:string):Promise<void> {
    const row=this.rowFor(cellId);
    // A disabled cell is skipped by the kernel anyway; do not pretend to run it.
    if(!row||row.classList.contains('is-disabled'))return Promise.resolve();
    const cell=this.readCells().find(item=>item.id===cellId);
    return cell?this.perform('run',[cell]):Promise.resolve();
  }

  /** Shift-Enter: run this cell and keep writing in the next one. */
  private runCellAndAdvance(cellId:string):void {
    const next=nextCellId(this.cells,cellId);
    void this.runCell(cellId);
    if(next&&!this.closed){this.wake(next);this.editors.get(next)?.view.focus();}
  }

  private async runStale():Promise<void> {
    const cells=this.staleCells();
    if(!cells.length)return;
    await this.perform('run',cells);
  }

  /**
   * A config write is a reactive cycle, so it owns the session like a run does.
   * The config is stored locally only after the kernel accepts it; `save()` reads
   * it from there, which is how `hide_code` and friends reach the file.
   */
  private async setCellConfig(cellId:string, patch:Partial<CellConfig>):Promise<void> {
    const backend=this.backend;
    if(!backend||!this.canEditStructure())return;
    const cell=this.cells.find(item=>item.id===cellId);
    if(!cell)return;
    const config=mergeCellConfig(readCellConfig(cell.config),patch);
    const operation=++this.operation;
    this.busy=true;this.updateControls();
    try {
      await backend.request('config',{cellId,config:wireConfig(config)});
      if(!shouldApplyResult({backend,operation},{backend:this.backend,operation:this.operation}))return;
      cell.config=config;
      // The setting is written into the file on save.
      this.dirty=true;
      const row=this.rowFor(cellId);
      if(row)this.applyCellConfig(row,cellId);
      // A column change reflows the DOM rows without touching outputs.
      if(patch.column!==undefined)this.reflowColumns();
      this.updateStatus();
    } catch(error) {
      this.structureFailed(backend,operation,error);
    } finally {
      if(operation===this.operation){this.busy=false;if(!this.closed)this.updateControls();}
    }
  }

  /** Rewrite cells with the server's formatter; the kernel is untouched. */
  private async formatCells(only?:string):Promise<void> {
    const backend=this.backend;
    if(!backend||!this.canEditStructure()||!this.cells.length)return;
    const codes:Record<string,string>={};
    for(const cell of this.cells) {
      if(only&&cell.id!==only)continue;
      // A markdown cell is prose; running the Python formatter over its bare
      // markdown would mangle the text. The wrapper is already canonical.
      if(this.markdownMode.has(cell.id))continue;
      codes[cell.id]=this.cellSource(cell.id);
    }
    if(!Object.keys(codes).length)return;
    const operation=++this.operation;
    this.busy=true;this.updateControls();
    try {
      const result=await backend.request('format',{codes});
      if(!shouldApplyResult({backend,operation},{backend:this.backend,operation:this.operation}))return;
      let changed=false;
      for(const [id,code] of Object.entries(result.codes??{})) {
        // Never let a formatter answer overwrite a markdown document.
        if(this.markdownMode.has(id))continue;
        this.wake(id);const editor=this.editors.get(id);
        if(!editor)continue;
        const current=editor.view.state.doc.toString();
        if(current===code)continue;
        // Replacing the document keeps the undo history instead of rebuilding it.
        editor.view.dispatch({changes:{from:0,to:current.length,insert:code}});
        changed=true;
      }
      if(changed){this.dirty=true;if(this.runPhase!=='none')this.changedSinceRun=true;this.updateStatus();}
    } catch(error) {
      this.structureFailed(backend,operation,error);
    } finally {
      if(operation===this.operation){this.busy=false;if(!this.closed)this.updateControls();}
    }
  }

  /**
   * Language-server completions. The kernel answers on the socket, so this is
   * async; a slow or empty answer must never break typing.
   */
  private async completeAt(cellId:string, context:CompletionContext):Promise<CompletionResult|null> {
    const backend=this.backend;
    if(!backend||this.closed||this.busy||this.connecting)return null;
    // Markdown cells are prose: Python completion over bare text is noise.
    if(this.markdownMode.has(cellId))return null;
    const word=context.matchBefore(/[\w.]*/);
    if(!word||(word.from===word.to&&!context.explicit))return null;
    try {
      const result=await backend.request('complete',{cellId,document:context.state.sliceDoc(0,context.pos)});
      const options=(result.options??[]).map(option=>({label:option.name,type:option.type||undefined,detail:option.type||undefined,info:option.info||undefined}));
      if(!options.length||this.closed)return null;
      return {from:Math.max(0,context.pos-(result.prefixLength??0)),options};
    } catch { return null; }
  }

  /**
   * Make the live notebook match `target`: drop what the target lacks, recreate
   * cells whose ids died with an earlier kernel, and keep the target's order.
   */
  private async adoptCells(backend:Backend, target:Cell[]):Promise<Cell[]> {
    const current=this.readCells();
    const currentIds=new Set(current.map(cell=>cell.id));
    const targetIds=new Set(target.map(cell=>cell.id));
    for(const cell of current) if(!targetIds.has(cell.id)) await backend.request('delete',{cellId:cell.id});
    const resolved:Cell[]=[];
    for(const cell of target) {
      // A surviving cell keeps its config; a recreated kernel cell starts from
      // marimo's defaults, which is what the kernel actually knows.
      if(currentIds.has(cell.id)) {resolved.push({id:cell.id,code:cell.code,config:cell.config}); continue;}
      const created=await backend.request('create');
      if(!created.cellId)throw new Error(this.plugin.t('适配层未返回单元格标识','The adapter did not return a cell id'));
      resolved.push({id:created.cellId,code:cell.code});
    }
    return resolved;
  }

  private syncOutputState(target:HTMLElement): void {
    const display=target.querySelector<HTMLElement>('.marimo-native-display');
    const consoleEl=target.querySelector<HTMLElement>('.marimo-native-console');
    const hasContent=!!(display?.childElementCount||consoleEl?.childElementCount);
    target.toggleClass('has-output',hasContent);
  }

  private renderOutput(target: HTMLElement, raw: unknown): void {
    if(isStdinOutput(raw)) {this.renderStdinPrompt(target, raw); return;}
    MarimoView.paint(this.plugin,this.filename,this.backend,(id,value)=>this.queueWidgetValue(id,value),target,raw);
  }
  static paint(plugin:MarimoPlugin,filename:string,backend:Backend|null,send:(id:string,value:unknown)=>void,target:HTMLElement,raw:unknown,shared?:()=>boolean):void {
    if(isStdinOutput(raw))return;
    const output=safeOutput(raw);
    // Failures keep their channel/mime so the view can apply the error tone.
    const errorClass=isErrorOutput(raw)?' is-error':'';
    if(output.kind==='image' && output.mime) {
      // `safeOutput` already restricted this to base64 raster data.
      const image=target.createEl('img',{cls:'marimo-native-image'});
      image.src=`data:${output.mime};base64,${output.text}`;
      image.alt=plugin.t('图像输出','Image output');
      return;
    }
    if(output.kind==='text') {if(output.text)target.createEl('pre',{cls:'marimo-native-text'+errorClass,text:output.text}); return;}
    if(output.kind==='plotly'||output.kind==='vega') {
      // The spec was JSON-validated by safeOutput; the chart libraries render
      // it through their locally bundled APIs, with a readable note on failure.
      try {
        const spec=JSON.parse(output.text) as unknown;
        if(output.kind==='plotly')void renderPlotly(target,spec);
        else void renderVega(target,spec);
      } catch { /* unreachable: safeOutput pre-parsed the same string */ }
      return;
    }
    if(output.kind==='html') {
      // Custom elements never survive the host sanitizer, so widgets are lifted
      // out of the raw string and the rest is sanitized as usual. marimo's
      // LaTeX wrapper cannot survive either, so it is unwrapped first.
      const extracted=extractUiElements(adaptMarimoTex(output.text));
      const fragment=sanitizeHTMLToDom(extracted.html);
      // marimo emits placeholder markup such as `<div></div>`; an output block with
      // no text and no visible structure must not reserve space or draw a divider.
      const visibleText=!!fragment.textContent?.trim();
      const visibleStructure=extracted.widgets.length>0||!!fragment.querySelector('pre,table,ul,ol,blockquote,hr,figure,code,h1,h2,h3,h4,h5,h6,img,[data-widget-slot]');
      if(!visibleText && !visibleStructure) return;
      // Inline raster data URLs survive; a relative src gets one chance to
      // resolve as a vault file (like the markdown preview does); anything
      // else is dropped.
      fragment.querySelectorAll('img').forEach(image=>{
        const src=image.getAttribute('src');
        let resolved=src;
        if(!isAllowedImageSource(src)) {
          const linkpath=normalizeLinkpath(src);
          const dest=linkpath?plugin.app.metadataCache.getFirstLinkpathDest(linkpath,filename):null;
          resolved=dest?plugin.app.vault.getResourcePath(dest):null;
        }
        if(!resolved) {image.remove(); return;}
        for(const attr of Array.from(image.attributes)) if(attr.name!=='src'&&attr.name!=='alt') image.removeAttribute(attr.name);
        image.setAttribute('src',resolved.trim());
      });
      // Static-only: no scripts, remote resources or interactive components.
      fragment.querySelectorAll('*').forEach(node=>{if(node.tagName==='IMG')return;if(isBlockedElement(node.tagName))node.remove();});
      fragment.querySelectorAll('span.paragraph').forEach(node=>{const paragraph=document.createElement('p');paragraph.append(...Array.from(node.childNodes));node.replaceWith(paragraph);});
      fragment.querySelectorAll('*').forEach(node=>{
        if(node.tagName==='IMG')return;
        for(const attr of Array.from(node.attributes)) if(isBlockedAttribute(attr.name))node.removeAttribute(attr.name);
      });
      const wrapper=target.createDiv({cls:'marimo-native-html'+errorClass});
      wrapper.appendChild(fragment);
      mountWidgets(wrapper, extracted.widgets, {
        shared:!!shared,
        send:(objectId,value)=>{if(!shared||shared())send(objectId,value);},
        invoke:async(namespace,functionName,args)=>{
          if(!backend||(shared&&!shared()))throw new Error(plugin.t('未连接内核','Kernel not connected'));
          return backend.request('function',{namespace,functionName,args});
        },
        translate:(zh,en)=>plugin.t(zh,en),
        sanitize:html=>sanitizeHTMLToDom(html),
      });
      return;
    }
    target.createDiv({cls:'marimo-native-unsupported',text:plugin.t('此输出类型尚未适配：','Output type not yet supported: ')+output.text});
  }

  /** `input()` prompt with a local answer box; the answer goes to the kernel. */
  private renderStdinPrompt(target: HTMLElement, raw: unknown): void {
    const prompt = typeof (raw as Record<string,unknown>)?.data === 'string' ? String((raw as Record<string,unknown>).data) : '';
    const row=target.createDiv({cls:'marimo-native-stdin'});
    row.createSpan({cls:'marimo-native-stdin-prompt',text:prompt||this.plugin.t('输入：','Input: ')});
    const input=row.createEl('input',{cls:'marimo-native-stdin-input',type:'text'});
    input.setAttr('aria-label',this.plugin.t('输入内容','Input value'));
    const send=row.createEl('button',{cls:'marimo-native-stdin-send',text:this.plugin.t('发送','Send')});
    send.setAttr('aria-label',this.plugin.t('发送输入','Send input'));
    const submit=()=>void this.answerStdin(input.value,row);
    input.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();submit();}});
    send.onclick=submit;
    // The run is blocked until this is answered, so bring it into view.
    row.scrollIntoView({block:'nearest'});
    input.focus();
  }

  // ------------------------------------------------------------ cell status

  /** Reflect a cell-op status onto the gutter button and the row. */
  private applyCellStatus(cellId:string, status:CellStatus): void {
    const row=this.body.querySelector<HTMLElement>(`.marimo-native-cell[data-cell-id="${CSS.escape(cellId)}"]`);
    if(!row)return;
    row.dataset.cellStatus=status;
    // Any cycle that reaches the cell executed (or restored) it, so the local
    // "edited since run" mark no longer applies.
    if(status==='running'||status==='queued'||status==='idle') delete row.dataset.stale;
    const run=row.querySelector<HTMLElement>('button[data-action="run-cell"]');
    if(run && !run.hidden) setIcon(run, status==='running'?'loader-2':'play');
  }
  /** A ended session must not leave spinners or stale marks behind. */
  private clearCellStatuses(): void {
    this.body.querySelectorAll<HTMLElement>('.marimo-native-cell[data-cell-status]').forEach(row=>{
      delete row.dataset.cellStatus;
      const run=row.querySelector<HTMLElement>('button[data-action="run-cell"]');
      if(run && !run.hidden) setIcon(run,'play');
    });
  }

  // ---------------------------------------------------------------- drafts

  /**
   * Persist unsaved edits as a recovery draft — but only while the notebook
   * still exists in the vault. Closing a leaf after the file was trashed must
   * not resurrect a draft the caller just removed.
   */
  private persistDraft():void {
    if(!this.dirty)return;
    if(!this.filename||!this.app.vault.getAbstractFileByPath(this.filename))return;
    try{this.plugin.saveRecovery(this.filename,this.readCells(),[...this.baseCodes]);}
    catch{new Notice(this.plugin.t('无法保存编辑草稿，请检查本机目录权限。','Could not save recovery draft. Check local directory permissions.'));}
  }

  private refreshRecovery():void {
    try{
      this.hasDraft = !!this.plugin.recovery.read(this.filename);
    }catch(error){this.hasDraft=false;new Notice(String(error));}
    this.updateControls();
  }
  /** Put pending local edits back onto a freshly connected session. */
  private async reapplyLocal(edits:Cell[]):Promise<void> {
    const backend=this.backend;
    if(!backend)return;
    const operation=this.operation;
    this.busy=true;this.updateControls();
    try {
      this.cells=await this.adoptCells(backend,edits);
      if(!shouldApplyResult({backend,operation},{backend:this.backend,operation:this.operation}))return;
      if(this.selectedId && !this.cells.some(cell=>cell.id===this.selectedId)) this.selectedId=this.cells[0]?.id??null;
      this.markStructuralChange();
      this.renderCells(false);
    } catch(error) {
      this.structureFailed(backend,operation,error);
    } finally {
      if(operation===this.operation){this.busy=false;if(!this.closed)this.updateControls();}
    }
  }
  private async restoreDraft():Promise<void> {
    try {
      const draft=this.plugin.recovery.read(this.filename);const backend=this.backend;
      if(!draft)return;
      // The offer is visible without a session; applying it needs one.
      if(!backend||!this.canEditStructure()){
        this.showNotice(this.plugin.t('连接后可恢复草稿。','Connect to restore the draft.'),'info');
        return;
      }
      if(JSON.stringify(draft.baseCodes)!==JSON.stringify(this.baseCodes))throw new Error(this.plugin.t('原文件与草稿基线不同，草稿保留供手动恢复。','Draft baseline differs from the file; draft retained for manual recovery.'));
      const operation=++this.operation;
      this.busy=true;this.updateControls();
      try {
        // A restored draft may add or remove cells, so it is adopted wholesale
        // instead of being written into an assumed one-to-one cell list.
        this.cells=await this.adoptCells(backend,draft.cells);
        if(!shouldApplyResult({backend,operation},{backend:this.backend,operation:this.operation}))return;
        this.selectedId=this.cells[0]?.id??null;
        this.markStructuralChange();
        this.renderCells(false);
        this.showNotice(this.plugin.t('草稿已恢复，尚未运行。','Draft restored; not executed.'),'info');
      } finally {
        if(operation===this.operation){this.busy=false;if(!this.closed)this.updateControls();}
      }
    } catch(error){new Notice(String(error));}
  }

  // ---------------------------------------------------------------- teardown

  private disconnect():void {
    void this.session?.close();this.session=undefined;
    this.operation++;this.busy=false;
    // A queued widget value has no session to reach any more.
    this.widgetPending.clear();
    this.persistDraft();
    const backend=this.backend;this.backend=null;
    void backend?.close().catch(error=>new Notice(String(error)));
    this.releaseLease();
    this.setCellsReadOnly();
    this.clearCellStatuses();
    this.runPhase='none';this.changedSinceRun=false;
    if(!this.closed){this.refreshRecovery();this.updateControls();}
  }
  private releaseLease():void {const lease=this.lease;this.lease=null;this.plugin.release(lease);}
  private async releaseFileSession():Promise<void> {
    this.persistDraft();
    this.disposeViewport();this.multi.clear();
    const session=this.session;this.session=undefined;
    if(this.previewTimer!==null){clearTimeout(this.previewTimer);this.previewTimer=null;}
    this.previewQueue=[];
    this.operation++;this.busy=false;this.connecting=false;this.stopping=false;this.notebookReady=false;
    this.widgetPending.clear();
    this.inspection?.abort();this.inspection=null;
    const backend=this.backend;this.backend=null;
    const lease=this.lease;this.lease=null;
    try{await (session?.leave(this)??backend?.close());}catch(error){new Notice(String(error));}
    finally {
      this.plugin.release(lease);
      this.sourceEditor?.destroy();this.sourceEditor=null;
      for(const editor of this.editors.values()) editor.view.destroy();
      this.editors.clear();this.outputs.clear();this.rows.clear();this.selectedRow=null;
      this.cells=[];this.baseCodes=[];this.dirty=false;this.runPhase='none';this.changedSinceRun=false;
      this.selectedId=null;this.hasDraft=false;
      this.variableDecls=[];this.variableValues.clear();this.datasets=[];
      this.publishVariables();
      if(this.restoreButton)this.restoreButton.hidden=true;
      if(this.body)this.body.empty();
      if(this.previewNote)this.previewNote.hidden=true;
    }
  }
  onClose():Promise<void> {
    if(this.closing)return this.closing;
    if(this.keyScope){this.app.keymap.popScope(this.keyScope);this.keyScope=null;}
    this.closed=true;this.loadGeneration++;this.inspection?.abort();
    this.exitOutputFullscreen();
    if(this.outlineTimer){clearTimeout(this.outlineTimer);this.outlineTimer=null;}
    if(this.previewTimer!==null){clearTimeout(this.previewTimer);this.previewTimer=null;}
    this.previewQueue=[];
    // The sidebar outline follows the active notebook; this one is gone.
    this.app.workspace.trigger('marimo-outline-changed',this);
    this.closing=this.releaseFileSession();return this.closing;
  }
}
