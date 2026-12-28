import {FuzzySuggestModal,MarkdownRenderChild,Notice,TFile,type Events} from 'obsidian';
import type MarimoPlugin from './main';
import {cellKey,parseReference,resolveCell} from './notebook-links';
import {MarimoView,VIEW_TYPE} from './view';
import type {Session} from './sessions';
import type {Cell} from './protocol';

interface Embed {
  session?:Session;owner?:Element;
  el:HTMLElement;note:string;file:string;toggle:HTMLButtonElement;
  attach:(session:Session)=>void;stop:()=>void;active:()=>boolean;
}

export function registerEmbeds(plugin:MarimoPlugin):void {
  const {app,library}=plugin,t=plugin.t.bind(plugin);
  const items=new Set<Embed>();
  const scope=(item:Embed)=>{
    const current=item.el.closest('.markdown-preview-view,.markdown-source-view,.marimo-native');
    if(current)item.owner=current;
    return item.owner??item.el.parentElement;
  };
  const group=(item:Embed)=>[...items].filter(other=>other.note===item.note&&other.file===item.file&&scope(other)===scope(item));
  const refresh=()=>{
    const seen=new Set<Embed>();
    for(const item of items){
      if(seen.has(item))continue;
      const list=group(item).sort((a,b)=>a.el.compareDocumentPosition(b.el)&Node.DOCUMENT_POSITION_PRECEDING?1:-1);
      const live=list.find(entry=>entry.active())?.session;
      const first=list.find(entry=>entry.el.isConnected);
      list.forEach(entry=>{
        if(live&&entry.el.isConnected&&!entry.session)entry.attach(live);
        seen.add(entry);entry.toggle.hidden=entry!==first;
        entry.toggle.setAttr('aria-pressed',String(!!live));
        entry.toggle.setText(live?t('停止交互','Stop interaction'):t('启用交互','Enable interaction'));
        entry.el.toggleClass('is-live',entry.active());
      });
    }
  };
  let scheduled=false;
  const schedule=()=>{if(!scheduled){scheduled=true;window.requestAnimationFrame(()=>{scheduled=false;refresh();});}};
  plugin.register(()=>{for(const item of items)item.stop();items.clear();});
  plugin.registerMarkdownCodeBlockProcessor('marimo-native',(source,el,ctx)=>{
    const ref=parseReference(source);
    if(!ref){el.setText(t('引用无效，请重新复制。','Invalid reference. Copy again.'));return;}
    const child=new MarkdownRenderChild(el);ctx.addChild(child);
    el.addClass('marimo-embed');
    const bar=el.createDiv({cls:'marimo-embed-bar'});
    const toggle=bar.createEl('button',{cls:'marimo-embed-toggle'});
    const open=bar.createEl('button',{cls:'marimo-embed-source'});
    const repair=bar.createEl('button',{text:t('重选单元格','Relink cell')});repair.hidden=true;
    const status=el.createDiv({cls:'marimo-embed-status',attr:{role:'status'}});
    const output=el.createDiv({cls:'marimo-embed-output'});
    const path=()=>library.path(ref.file);
    if(ref.id&&library.key(ref.file,ref.id)!==ref.id)ref.cell=ref.id;
    const key=()=>library.key(ref.file,ref.cell);
    const label=()=>{
      const name=library.name(ref.file,ref.cell);
      open.setText([path(),name|| (ref.position?t(`单元格 ${ref.position}`,`Cell ${ref.position}`):'')].filter(Boolean).join(' · '));
      toggle.title=t('使用本机 Python 运行 ','Run with local Python: ')+path();
      open.title=t('定位源码','Locate source');
    };
    let off:(()=>void)|undefined;
    let epoch=0;
    const offline=async()=>{
      const generation=++epoch;label();output.empty();output.inert=false;status.empty();
      const shot=library.snapshot(ref.file,ref.cell);
      if(!shot)return;
      if(shot.image&&/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(shot.image))output.createEl('img',{attr:{src:shot.image,alt:t('上次结果','Last result')}});
      else output.createEl('pre',{text:shot.text});
      const file=app.vault.getAbstractFileByPath(path());
      const digest=file instanceof TFile?cellKey(await app.vault.cachedRead(file)):'';
      if(generation!==epoch)return;
      status.setText((digest===shot.source?t('离线快照','Offline snapshot'):t('源码已变化 · 历史快照','Source changed · Previous result'))+' · '+new Date(shot.time).toLocaleString());
    };
    const stop=()=>{const release=off;off=undefined;item.session=undefined;release?.();void offline();schedule();};
    const attach=(session:Session)=>{
      if(off||!items.has(item)||session.file!==path())return;
      item.session=session;++epoch;status.empty();label();
      off=session.bind(ref.cell,output,stop);
      repair.hidden=!!off;
      if(!off)status.setText(t('未找到唯一单元格，请重新选择。','No unique match. Relink this cell.'));
      schedule();
    };
    const item:Embed={el,note:ctx.sourcePath,file:ref.file,toggle,attach,stop,active:()=>!!off};
    items.add(item);schedule();void offline();
    const visibility=new IntersectionObserver(schedule,{rootMargin:'900px'});
    visibility.observe(el);child.register(()=>visibility.disconnect());
    child.register(()=>{items.delete(item);++epoch;off?.();off=undefined;schedule();});
    child.registerEvent(app.vault.on('rename',()=>{
      if(item.session&&item.session.file!==path())stop();
      else if(!off)void offline();else label();
    }));
    child.registerEvent(app.vault.on('create',file=>{if(file.path===ref.file)stop();}));
    child.registerEvent((app.workspace as Events).on('marimo-label-change',label));
    child.registerEvent((app.workspace as Events).on('marimo-reference-change',(file,original)=>{
      if(path()!==file||ref.cell!==original)return;
      stop();repair.hidden=true;
      status.setText(t('引用已更新，请启用交互。','Reference updated. Enable interaction.'));
    }));
    child.registerEvent(app.vault.on('modify',file=>{if(!off&&file.path===path())void offline();}));
    open.onclick=async()=>{
      const file=app.vault.getAbstractFileByPath(path());
      if(!(file instanceof TFile)){status.setText(t('找不到源文件','Source missing'));return;}
      try{
        await plugin.openFile(file);
        const view=app.workspace.getLeavesOfType(VIEW_TYPE).map(l=>l.view).find(v=>v instanceof MarimoView&&v.file?.path===path());
        if(view instanceof MarimoView&&!view.revealReference(key()))repair.hidden=false;
      }catch(error){new Notice(String(error));}
    };
    toggle.onclick=async()=>{
      const list=group(item);
      if(list.some(entry=>entry.active())){for(const entry of list)entry.stop();return;}
      const file=path();toggle.disabled=true;toggle.setText(t('连接中…','Connecting…'));
      try{
        const session=await plugin.sessions.enable(file);
        try{for(const entry of group(item))if(items.has(entry)&&entry.el.isConnected)entry.attach(session);}
        finally{session.collect();}
      }catch(error){status.setText(String(error));}
      finally{toggle.disabled=false;refresh();}
    };
    repair.onclick=()=>{
      const view=app.workspace.getLeavesOfType(VIEW_TYPE).map(l=>l.view).find(v=>v instanceof MarimoView&&v.file?.path===path());
      if(!(view instanceof MarimoView)){new Notice(t('请先打开源文件。','Open the source first.'));return;}
      const cells=view.cells;
      new class extends FuzzySuggestModal<Cell>{
        getItems(){return cells.filter(c=>c.code.trim()&&resolveCell(cells,cellKey(c.code))===c.id);}
        getItemText(c:Cell){return `${cells.indexOf(c)+1} · ${c.code.slice(0,100)}`;}
        onChooseItem(c:Cell){
          library.relink(ref.file,ref.cell,cellKey(c.code));
          app.workspace.trigger('marimo-reference-change',path(),ref.cell);
        }
      }(app).open();
    };
  });
}
