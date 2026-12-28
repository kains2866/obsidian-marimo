import {FileSystemAdapter, FuzzySuggestModal, getLanguage, Notice, Plugin, PluginSettingTab, TFile, TFolder, type SettingDefinitionItem} from 'obsidian';
import {existsSync, realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve, sep} from 'node:path';
import {createHash} from 'node:crypto';
import {RecoveryStore, normalizePython} from './recovery';
import {MarimoView, VIEW_TYPE} from './view';
import {MarimoOutlineView, VIEW_TYPE_OUTLINE} from './outline-view';
import {MarimoVariablesView, VIEW_TYPE_VARIABLES} from './variables-view';
import {MarimoChatView, VIEW_TYPE_CHAT} from './chat-view';
import {NOTEBOOK_TEMPLATE, nextNotebookPath} from './notebook-file';
import type {Cell} from './protocol';
import {WriterLocks,type WriterLease} from './writer-lock';
import {defaultPythonPath} from './python-path';
import {autoConnectEnabled} from './execution-preferences';
import {registerEmbeds} from './live-embed';
import {Library} from './library';
import {Sessions} from './sessions';

interface Settings {pythonPath: string;associatePython:boolean;renderMarkdown:boolean;autoConnect:boolean;aiBaseUrl:string;aiApiKey:string;aiModel:string;aiInline:boolean;openDockViews:string[]}
export default class MarimoPlugin extends Plugin {
  library!:Library;
  sessions=new Sessions(this);
  settings: Settings = {pythonPath:'',associatePython:true,renderMarkdown:true,autoConnect:false,aiBaseUrl:'',aiApiKey:'',aiModel:'',aiInline:true,openDockViews:['marimo-native-outline']};
  private associationStatus='';
  recovery!:RecoveryStore;
  private writers = new WriterLocks();
  t(zh: string, en: string): string {return getLanguage().toLowerCase().startsWith('zh') ? zh : en;}
  async onload(): Promise<void> {
    const fallback=this.defaultPython();
    const savedSettings=await this.loadData();
    this.settings={pythonPath:normalizePython(savedSettings?.pythonPath,existsSync(fallback)?fallback:'python3'),associatePython:savedSettings?.associatePython!==false,renderMarkdown:savedSettings?.renderMarkdown!==false,autoConnect:autoConnectEnabled(savedSettings?.autoConnect),aiBaseUrl:String(savedSettings?.aiBaseUrl??''),aiApiKey:String(savedSettings?.aiApiKey??''),aiModel:String(savedSettings?.aiModel??''),aiInline:savedSettings?.aiInline!==false,openDockViews:Array.isArray(savedSettings?.openDockViews)?savedSettings.openDockViews.map(String):['marimo-native-outline']};
    this.recovery=new RecoveryStore(join(homedir(),'.local','state','obsidian-marimo','drafts',createHash('sha256').update(this.absoluteRoot()).digest('hex')));
    this.registerView(VIEW_TYPE,leaf=>new MarimoView(leaf,this));
    this.library=new Library(join(homedir(),'.local','state','obsidian-marimo','library',createHash('sha256').update(this.absoluteRoot()).digest('hex')));
    const registerFile=(file:TFile)=>{
      if(file.extension==='py')this.library.created(file.path);
    };
    this.app.vault.getFiles().forEach(registerFile);
    this.registerEvent(this.app.vault.on('create',file=>{if(file instanceof TFile)registerFile(file);}));
    this.registerEvent(this.app.vault.on('rename',(file,old)=>{
      this.sessions.removed(old);
      if(old.endsWith('.py')&&file instanceof TFile&&file.extension==='py')this.library.rename(old,file.path);
      else if(file instanceof TFile)registerFile(file);
    }));
    this.registerEvent(this.app.vault.on('delete',file=>this.sessions.removed(file.path)));
    registerEmbeds(this);
    for(const [key,label] of [
      ['versions',this.t('检查点与版本比较','Checkpoints and comparison')],['links',this.t('单元格命名与引用','Cell names and references')],
      ['batch',this.t('批量编辑单元格','Batch cell actions')],['environment',this.t('Python 环境与依赖','Python environments and dependencies')],
      ['graph',this.t('交互依赖图','Interactive dependency graph')],['data',this.t('浏览变量与数据表','Browse variables and tables')],['ai',this.t('AI 关联笔记','AI with a linked note')],
    ] as const)this.addCommand({id:'tools-'+key,name:label,checkCallback:checking=>{
      const view=this.app.workspace.getActiveViewOfType(MarimoView);if(!view)return false;
      if(!checking)view.tools(key);return true;
    }});
    for(const [id,name] of [
      ['companion',this.t('打开配套笔记','Open companion note')],
      ['backlinks',this.t('查看 Notebook 反向链接','Show notebook backlinks')],
      ['copy-reference',this.t('复制单元格交互引用','Copy interactive cell reference')],
    ] as const)this.addCommand({id,name,checkCallback:checking=>
      this.app.workspace.getActiveViewOfType(MarimoView)?.knowledgeAction(id,checking)??false});
    for(const step of [-1,1] as const)this.addCommand({
      id:step===1?'next-cell':'previous-cell',
      name:step===1?this.t('下一个单元格','Next cell'):this.t('上一个单元格','Previous cell'),
      hotkeys:[{modifiers:['Mod','Alt'],key:step===1?'ArrowDown':'ArrowUp'}],
      checkCallback:checking=>this.app.workspace.getActiveViewOfType(MarimoView)?.navigateCell(step,checking)??false,
    });
    // marimo's outline lives in Obsidian's right dock, next to the core
    // Outline view, and follows the active notebook automatically.
    this.registerView(VIEW_TYPE_OUTLINE,leaf=>new MarimoOutlineView(leaf,this));
    this.registerView(VIEW_TYPE_VARIABLES,leaf=>new MarimoVariablesView(leaf,this));
    // marimo's chat panel, docked in Obsidian's sidebar.
    this.registerView(VIEW_TYPE_CHAT,leaf=>new MarimoChatView(leaf,this));
    const openDock=(type:string):void=>{void this.openDockView(type);};
    this.addCommand({id:'open-marimo-chat',name:this.t('打开 marimo AI 对话','Open marimo AI chat'),callback:()=>openDock(VIEW_TYPE_CHAT)});
    this.addCommand({id:'open-marimo-outline',name:this.t('打开 marimo 大纲','Open marimo outline'),callback:()=>openDock(VIEW_TYPE_OUTLINE)});
    this.addCommand({id:'open-marimo-variables',name:this.t('打开 marimo 变量面板','Open marimo variables'),callback:()=>openDock(VIEW_TYPE_VARIABLES)});
    // Obsidian drops custom dock leaves when the plugin reloads or quits
    // before saving the workspace, so the remembered panels are re-opened
    // once the layout exists. Closing a panel prunes it from the list.
    // The restore waits for Obsidian to finish replaying its own workspace
    // state, and a dedupe pass collapses any double leaves that race creates.
    this.app.workspace.onLayoutReady(()=>{window.setTimeout(()=>this.restoreDockViews(),1500);});
    this.registerEvent(this.app.workspace.on('layout-change',()=>{
      const kept=this.settings.openDockViews.filter(type=>{
        let found=false;
        this.app.workspace.iterateAllLeaves(leaf=>{if(leaf.getViewState().type===type)found=true;});
        return found;
      });
      if(kept.length===this.settings.openDockViews.length)return;
      this.settings.openDockViews=kept;
      void this.saveData(this.settings);
    }));
    // Escape hatch for the native features this frontend does not rebuild;
    // the adapter keeps the access token, so nothing secret reaches the UI.
    this.addCommand({id:'open-marimo-in-browser',name:this.t('在浏览器打开原生 marimo 编辑器','Open native marimo editor in browser'),callback:()=>{
      const view=this.app.workspace.getActiveViewOfType(MarimoView);
      if(!view) {new Notice(this.t('请先打开一个 marimo notebook。','Open a marimo notebook first.'));return;}
      void view.openInBrowser();
    }});
    this.addCommand({id:'marimo-toggle-fullscreen',name:this.t('整个 notebook 进入/退出全屏','Toggle notebook fullscreen'),callback:()=>{
      const view=this.app.workspace.getActiveViewOfType(MarimoView);
      if(!view) {new Notice(this.t('请先打开一个 marimo notebook。','Open a marimo notebook first.'));return;}
      view.toggleViewFullscreen();
    }});
    this.addCommand({id:'marimo-generate-with-ai',name:this.t('用 AI 生成单元格','Generate a cell with AI'),callback:()=>{
      const view=this.app.workspace.getActiveViewOfType(MarimoView);
      if(!view) {new Notice(this.t('请先打开一个 marimo notebook。','Open a marimo notebook first.'));return;}
      view.startAI();
    }});
    this.addCommand({id:'marimo-refactor-with-ai',name:this.t('用 AI 重构当前单元格','Refactor current cell with AI'),callback:()=>{
      const view=this.app.workspace.getActiveViewOfType(MarimoView);
      if(!view) {new Notice(this.t('请先打开一个 marimo notebook。','Open a marimo notebook first.'));return;}
      if(!view.selectedId) {new Notice(this.t('请先选中一个单元格。','Select a cell first.'));return;}
      view.promptRefactor(view.selectedId);
    }});
    if(this.settings.associatePython) {      try{this.registerExtensions(['py'],VIEW_TYPE);this.associationStatus=this.t('点击 Python 文件会在此插件中打开，普通脚本只读显示。','Clicking Python files opens this view; ordinary scripts are shown read-only.');}
      catch{this.associationStatus=this.t('Python 文件已由其他插件接管，保留原关联；可使用右键菜单或命令打开。','Another plugin handles Python files. Its association is preserved; use the context menu or command.');}
    }else this.associationStatus=this.t('未关联 Python 文件；可使用右键菜单或命令打开。','Python file association is disabled; use the context menu or command.');
    const open = (file:TFile) => void this.openFile(file).catch(error=>new Notice(String(error)));
    const pluginForPicker=this;
    this.addCommand({id:'open-native-marimo',name:this.t('以原生 marimo 视图打开','Open in native marimo view'),callback:()=>{
      const file=this.app.workspace.getActiveFile();
      if(file?.extension==='py') {open(file);return;}
      new class extends FuzzySuggestModal<TFile> {
        getItems(): TFile[] {return pluginForPicker.app.vault.getFiles().filter(file=>file.extension==='py');}
        getItemText(file:TFile): string {return file.path;}
        onChooseItem(file:TFile): void {open(file);}
      }(this.app).open();
    }});
    this.registerEvent(this.app.workspace.on('file-menu',(menu,file)=>{
      if(file instanceof TFile && file.extension==='py') menu.addItem(item=>item.setTitle(this.t('以原生 marimo 视图打开','Open in native marimo view')).setIcon('notebook-pen').onClick(()=>open(file)));
      // Folders get the create entry, so a new notebook can be started where
      // the user is already looking instead of at the vault root.
      else if(file instanceof TFolder) menu.addItem(item=>item.setTitle(this.t('新建 marimo notebook','New marimo notebook')).setIcon('file-plus-2').onClick(()=>void this.createNotebook(file.path)));
    }));
    this.addCommand({id:'new-marimo-notebook',name:this.t('新建 marimo notebook','New marimo notebook'),callback:()=>void this.createNotebook()});
    this.addRibbonIcon('notebook-pen',this.t('新建 marimo notebook','New marimo notebook'),()=>void this.createNotebook());
    const plugin=this;
    this.addSettingTab(new class extends PluginSettingTab {
      getSettingDefinitions(): SettingDefinitionItem[] {return [
        {name:plugin.t('打开文件自动连接','Auto-connect on open'),desc:plugin.t('打开 marimo notebook 后立即启动内核并运行（本地 Python，拥有当前用户权限），无需手动点击连接。','Opening a marimo notebook starts its kernel and runs it right away (local Python with your user permissions); no manual connect click.'),control:{type:'toggle',key:'autoConnect',defaultValue:false}},
        {name:plugin.t('自动渲染 Markdown 单元格','Auto-render markdown cells'),desc:plugin.t('单个 mo.md(...) 调用的单元格直接以 Obsidian 排版显示（公式、内链、嵌入），Python 代码折叠，点击预览即可编辑。更改后重新加载插件生效。','A cell that is a single mo.md(...) call renders with Obsidian markdown (math, links, embeds) with the Python code folded; click the preview to edit. Reload the plugin to apply.'),control:{type:'toggle',key:'renderMarkdown',defaultValue:true}},
        {name:plugin.t('点击 Python 文件打开','Open Python files on click'),desc:plugin.associationStatus+' '+plugin.t('默认只读预览，手动连接后执行；自动连接开启时会直接执行。更改文件关联后重新加载插件生效。','Files open read-only by default. Connecting executes code; enabling auto-connect executes on open. Reload to change file association.'),control:{type:'toggle',key:'associatePython',defaultValue:true}},
        {name:plugin.t('marimo Python 路径','marimo Python path'),desc:plugin.t('须安装 marimo 0.25.2，其他版本会被拒绝。连接时仅在本机回环地址启动带认证的服务，断开或关闭页面即结束该进程。','Requires marimo 0.25.2; other versions are rejected. Connecting starts an authenticated loopback-only service that is stopped when you disconnect or close the view.'),control:{type:'text',key:'pythonPath',defaultValue:fallback}},
        {name:plugin.t('AI 端点（OpenAI 兼容）','AI endpoint (OpenAI-compatible)'),desc:plugin.t('可选。AI 功能会把代码上下文及变量预览发送至此端点，例如 https://api.openai.com/v1；留空不发送 AI 请求。','Optional. AI sends code context and variable previews to this endpoint, e.g. https://api.openai.com/v1. Leave empty to disable AI requests.'),control:{type:'text',key:'aiBaseUrl',defaultValue:''}},
        {name:plugin.t('AI 密钥','AI key'),desc:plugin.t('以 Bearer 头发送到配置的端点；明文保存在仓库插件 data.json 中，可能随同步工具同步。','Sent as a Bearer header to your endpoint. Stored as plaintext in the plugin data.json; vault sync tools may sync it.'),control:{type:'text',key:'aiApiKey',defaultValue:''}},
        {name:plugin.t('AI 模型','AI model'),desc:plugin.t('例如 gpt-4o-mini。','e.g. gpt-4o-mini.'),control:{type:'text',key:'aiModel',defaultValue:''}},
        {name:plugin.t('AI 行内补全','AI inline completion'),desc:plugin.t('在单元格中打字停顿后显示灰色建议（幽灵文本），Tab 接受，Esc 取消。需配置上方端点与密钥。','After a short pause, a gray ghost suggestion appears in the cell; Tab accepts, Escape dismisses. Requires the endpoint and key above.'),control:{type:'toggle',key:'aiInline',defaultValue:true}},
      ];}
    }(this.app,this));
  }
  /** Platform-correct marimo interpreter: uv's layout differs on Windows. */
  defaultPython():string {
    return defaultPythonPath({platform:process.platform,home:homedir(),exists:existsSync});
  }
  getPythonPath():string {return normalizePython(this.settings.pythonPath,this.defaultPython());}
  async onExternalSettingsChange(): Promise<void> {const saved=await this.loadData();this.settings={pythonPath:normalizePython(saved?.pythonPath,this.settings.pythonPath),associatePython:saved?.associatePython!==false,renderMarkdown:saved?.renderMarkdown!==false,autoConnect:autoConnectEnabled(saved?.autoConnect),aiBaseUrl:String(saved?.aiBaseUrl??this.settings.aiBaseUrl),aiApiKey:String(saved?.aiApiKey??this.settings.aiApiKey),aiModel:String(saved?.aiModel??this.settings.aiModel),aiInline:saved?.aiInline!==false,openDockViews:Array.isArray(saved?.openDockViews)?saved.openDockViews.map(String):this.settings.openDockViews};}
  /** Re-open remembered sidebar panels and collapse any racing duplicates. */
  private restoreDockViews(): void {
    const hasLeaf=(type:string):boolean=>{
      let found=false;
      this.app.workspace.iterateAllLeaves(leaf=>{if(leaf.getViewState().type===type)found=true;});
      return found;
    };
    for(const type of this.settings.openDockViews){
      if(hasLeaf(type))continue;
      const leaf=this.app.workspace.getRightLeaf(false);
      if(!leaf)continue;
      void leaf.setViewState({type,active:false});
    }
    // Obsidian may replay its saved layout after we restore; extra leaves of
    // the same panel would stack, so keep the first of each type only.
    window.setTimeout(()=>{
      for(const type of this.settings.openDockViews){
        const leaves=this.app.workspace.getLeavesOfType(type);
        for(const extra of leaves.slice(1))extra.detach();
      }
    },1000);
  }
  /**
   * Open (or reveal) a sidebar panel and remember it, so it survives the
   * plugin reloads that Obsidian uses to apply updates and settings changes.
   */
  private async openDockView(type:string): Promise<void> {
    const existing=this.app.workspace.getLeavesOfType(type)[0];
    const leaf=existing??this.app.workspace.getRightLeaf(false);
    if(!leaf)return;
    if(!existing)await leaf.setViewState({type,active:true});
    this.app.workspace.revealLeaf(leaf);
    if(!this.settings.openDockViews.includes(type)){
      this.settings.openDockViews=[...this.settings.openDockViews,type];
      await this.saveData(this.settings);
    }
  }
  async openFile(file:TFile): Promise<void> {
    const existing=this.app.workspace.getLeavesOfType(VIEW_TYPE).find(leaf=>!leaf.isDeferred&&leaf.view instanceof MarimoView&&!leaf.view.isClosed()&&leaf.view.getState().filename===file.path);
    if(existing){await this.app.workspace.revealLeaf(existing);this.app.workspace.setActiveLeaf(existing,{focus:true});return;}
    let anotherWriter=false;this.app.workspace.iterateAllLeaves(leaf=>{if((leaf.view as unknown as {file?:TFile}).file?.path===file.path)anotherWriter=true;});
    if(anotherWriter)throw new Error(this.t('请先关闭此文件的其他编辑视图。','Close other editors of this file first.'));
    const leaf=this.app.workspace.getLeaf('tab');
    await leaf.setViewState({type:VIEW_TYPE,state:{file:file.path},active:true});
  }
  /** Create and preview a standard notebook; execution follows the opt-in setting. */
  async createNotebook(folder?:string): Promise<void> {
    try {
      const target=folder??this.defaultFolder();
      const path=nextNotebookPath(target,candidate=>this.app.vault.getAbstractFileByPath(candidate)!==null);
      const file=await this.app.vault.create(path,NOTEBOOK_TEMPLATE);
      await this.openFile(file);
      const leaf=this.app.workspace.getLeavesOfType(VIEW_TYPE).find(candidate=>candidate.view instanceof MarimoView&&candidate.view.getState().filename===file.path);
      const view=leaf?.view;
      if(this.settings.autoConnect&&view instanceof MarimoView) await view.autoConnect();
      else new Notice(this.t('已创建 '+path+'，请手动连接。','Created '+path+'; connect it manually.'));
    } catch(error) {new Notice(String(error));}
  }
  /** New notebooks start where the open file lives, not always at the root. */
  private defaultFolder(): string {
    const parent=this.app.workspace.getActiveFile()?.parent;
    return parent && parent.path!=='/' ? parent.path : '';
  }
  private absoluteRoot():string {
    const adapter=this.app.vault.adapter;if(!(adapter instanceof FileSystemAdapter))throw new Error('A desktop filesystem vault is required');return resolve(adapter.getBasePath());
  }
  absolutePath(filename:string): string {
    const adapter=this.app.vault.adapter;
    if(!(adapter instanceof FileSystemAdapter))throw new Error('A desktop filesystem vault is required');
    const root=resolve(adapter.getBasePath()); const target=resolve(root,filename);
    if(!target.startsWith(root+sep))throw new Error('Notebook must be inside this vault');
    return target;
  }
  async claim(filename:string,view:MarimoView):Promise<WriterLease> {
    return this.writers.claim(realpathSync(this.absolutePath(filename)),view);
  }
  release(lease:WriterLease|null):void {this.writers.release(lease);}
  saveRecovery(filename:string,cells:Cell[],baseCodes:string[]):string {return this.recovery.write(filename,cells,baseCodes);}
  onunload(): void {this.sessions.close();for(const view of this.writers.owners())void view.onClose();}
}
