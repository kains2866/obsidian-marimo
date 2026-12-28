import {Notice,TFile} from 'obsidian';
import {readFileSync,realpathSync} from 'node:fs';
import {sep} from 'node:path';
import {Backend} from './bridge';
import {LiveOutputs} from './live-outputs';
import {VariableReplay} from './variable-replay';
import {cellKey,resolveCell} from './notebook-links';
import type MarimoPlugin from './main';
import type {BackendMessage,Cell} from './protocol';
import {isStdinOutput} from './protocol';
import {MarimoView,VIEW_TYPE} from './view';
import {chartPng} from './chart-embed';
import {inspectSource} from './inspection';
import inspectorSource from '../python/inspect_notebook.py';

export class Session {
  readonly backend:Backend;
  readonly live=new LiveOutputs();
  readonly roots=new Set<HTMLElement>();
  private frames=new Map<string,BackendMessage>();
  private previews=new VariableReplay();
  private values=new Map<string,number>();
  private refreshControls=new Map<HTMLElement,()=>void>();
  private started?:Promise<void>;
  private stopped=false;
  private running=true;
  private sending=false;
  private editor?:MarimoView;
  cells:Cell[]=[];
  source:string;
  readonly file:string;
  private plugin:MarimoPlugin;
  constructor(plugin:MarimoPlugin,file:string){
    this.plugin=plugin;this.file=file;
    const path=plugin.absolutePath(file);
    this.source=cellKey(readFileSync(path,'utf8'));
    this.backend=new Backend(plugin.getPythonPath(),path,frame=>this.receive(frame));
  }
  async start(editor?:MarimoView):Promise<void>{
    const replay=!!this.started;
    if(editor){
      if(this.editor&&this.editor!==editor)throw new Error('Notebook already open');
      this.editor=editor;
      if(replay&&this.cells.length){
        editor.receive({type:'ready',cells:this.cells.map(c=>({...c}))});
        for(const frame of this.frames.values())editor.receive(frame);
        editor.receive({type:'event',data:{op:'variable-values',variables:this.previews.values()}});
        if(!this.running)editor.receive({type:'event',data:{op:'completed-run',outcome:'succeeded'}});
        for(const [id,value] of this.values)editor.syncControl(id,value);
      }
    }
    this.started??=this.backend.start().catch(error=>{void this.close();throw error;});
    await this.started;
  }
  private receive(frame:BackendMessage):void {
    if(this.stopped)return;
    if(frame.type==='ready')this.cells=frame.cells.map(c=>({...c}));
    if(frame.type==='event'){
      const data=frame.data;
      if(data.op==='completed-run')this.running=false;
      if(data.op==='cell-op'){
        if(!this.editor&&[data.console].flat().some(isStdinOutput)){
          new Notice(this.plugin.t('需要输入，请在 Notebook 运行。','Input required. Run this notebook in the editor.'));void this.close();return;
        }
        if(data.output){
          const id=String(data.cell_id);
          for(const objectId of this.values.keys())if(objectId.startsWith(id+'-'))this.values.delete(objectId);
          this.frames.set(id,{type:'event',data:{op:'cell-op',cell_id:id,output:data.output}});
          this.live.publish(id,data.output);
        }
      }else{
        if(data.op==='variables'||data.op==='variable-values')this.previews.update(data.op,data.variables);
        if(data.op==='variables'||data.op==='datasets')this.frames.set('meta:'+data.op,frame);
      }
    }
    this.editor?.receive(frame);
    if(frame.type==='error')void this.close();
  }
  async ready():Promise<void>{
    await this.start();
    const deadline=Date.now()+45000;
    while(this.running&&!this.stopped&&Date.now()<deadline)await new Promise(r=>setTimeout(r,50));
    if(this.stopped||this.running||this.editor&&(!this.editor.canShare()||this.editor.hasUnsavedChanges()))throw new Error(this.plugin.t('请先运行并保存 Notebook。','Run and save the notebook first.'));
  }
  saved(cells:Cell[]):void {
    this.plugin.library.saved(this.file,this.cells,cells);
    this.cells=cells.map(c=>({...c}));
    this.source=cellKey(readFileSync(this.plugin.absolutePath(this.file),'utf8'));
  }
  mirror(id:string,value:unknown):void {
    if(typeof value!=='number')return;
    this.values.set(id,value);
    for(const root of this.roots){
      MarimoView.syncSlider(root,id,value);
      if(root.querySelector(`[data-object-id="${CSS.escape(id)}"]`))this.refreshControls.get(root)?.();
    }
  }
  private async send(id:string,value:unknown):Promise<void> {
    if(this.stopped||this.sending)return;
    if(this.editor){if(this.editor.canShare())this.editor.queueWidgetValue(id,value);return;}
    this.mirror(id,value);this.sending=true;
    for(const root of this.roots)root.inert=true;
    try{await this.backend.request('ui',{objectId:id,widgetValue:value});}
    catch(error){if(!this.stopped){new Notice(String(error));void this.close();}}
    finally{this.sending=false;for(const root of this.roots)root.inert=false;}
  }
  bind(key:string,root:HTMLElement,end:()=>void):(()=>void)|undefined {
    const id=resolveCell(this.cells,this.plugin.library.key(this.file,key));
    if(!id||this.stopped)return;
    let timer:number|undefined;
    const off=this.live.observe(id,(raw,valid)=>{
      root.empty();window.clearTimeout(timer);
      this.refreshControls.delete(root);
      if(raw===undefined)return;
      try {
        MarimoView.paint(this.plugin,this.file,this.backend,(k,v)=>void this.send(k,v),root,raw,()=>valid()&&root.isConnected);
        for(const [objectId,value] of this.values)MarimoView.syncSlider(root,objectId,value);
        const source=this.source;
        const capture=async()=>{
          if(!valid()||this.editor?.hasUnsavedChanges())return;
          try{
            const chart=root.querySelector<HTMLElement>('.marimo-native-chart');
            const image=chart?await chartPng(chart):root.querySelector('img')?.getAttribute('src')??undefined;
            const text=chart?'':root.innerText.trim();
            if(valid()&&(text||image))this.plugin.library.cache(this.file,key,{source,time:Date.now(),text,image});
          }catch{ /* A chart may still be measuring or disallow raster capture. */ }
        };
        const schedule=()=>{window.clearTimeout(timer);timer=window.setTimeout(capture,650);};
        this.refreshControls.set(root,schedule);schedule();
      }catch{root.setText(this.plugin.t('无法显示结果','Cannot render output'));}
    },end);
    this.roots.add(root);
    return ()=>{window.clearTimeout(timer);off();this.refreshControls.delete(root);this.roots.delete(root);this.collect();};
  }
  leave(editor:MarimoView):Promise<void>{
    if(this.editor!==editor)return Promise.resolve();
    this.editor=undefined;
    if(!this.roots.size||editor.hasUnsavedChanges())return this.close();
    return Promise.resolve();
  }
  collect():void {if(!this.roots.size&&!this.editor)void this.close();}
  close():Promise<void>{
    if(!this.stopped){
      this.stopped=true;this.plugin.sessions.forget(this);this.editor=undefined;
      this.live.reset();this.frames.clear();this.values.clear();
    }
    return this.backend.close();
  }
}

export class Sessions {
  private pool=new Map<string,Session>();
  private plugin:MarimoPlugin;
  constructor(plugin:MarimoPlugin){this.plugin=plugin;}
  get(file:string):Session {
    const existing=this.pool.get(file);if(existing)return existing;
    const vault=this.plugin.app.vault;
    const target=vault.getAbstractFileByPath(file);
    if(!(target instanceof TFile)||target.extension!=='py')throw new Error('Notebook not found');
    const path=this.plugin.absolutePath(file);
    const root=realpathSync(path.slice(0,-file.length));
    if(!realpathSync(path).startsWith(root+sep))throw new Error('Notebook outside vault');
    const session=new Session(this.plugin,file);this.pool.set(file,session);return session;
  }
  async enable(file:string):Promise<Session>{
    const view=this.plugin.app.workspace.getLeavesOfType(VIEW_TYPE).map(l=>l.view).find((v):v is MarimoView=>v instanceof MarimoView&&!v.isClosed()&&v.file?.path===file);
    if(view&&!this.pool.has(file))await view.autoConnect();
    if(view&&!this.pool.has(file))throw new Error('Could not connect notebook');
    if(!this.pool.has(file)){
      const source=this.plugin.app.vault.getAbstractFileByPath(file);
      if(!(source instanceof TFile))throw new Error('Source missing');
      const preview=await inspectSource(this.plugin.getPythonPath(),await this.plugin.app.vault.read(source),inspectorSource);
      if(!preview.isMarimo||preview.error)throw new Error('Expected a standard marimo notebook');
    }
    const session=this.get(file);
    try{await session.ready();return session;}catch(error){session.collect();throw error;}
  }
  forget(session:Session):void {if(this.pool.get(session.file)===session)this.pool.delete(session.file);}
  removed(file:string):void {void this.pool.get(file)?.close();}
  close():void {for(const session of this.pool.values())void session.close();}
}
