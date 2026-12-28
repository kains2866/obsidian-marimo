import {FuzzySuggestModal,Modal,Notice,type TFile} from 'obsidian';
import type MarimoPlugin from './main';
import type {MarimoView} from './view';
import {cellKey,parseReference} from './notebook-links';
import {compareCells} from './library';
import {graphEdges,interpreters,probe,selectedContext} from './notebook-tools';
import {chatWithAI} from './ai';

export type Tool='versions'|'links'|'batch'|'environment'|'graph'|'data'|'ai';

function button(parent:HTMLElement,label:string,run:()=>unknown){
  const el=parent.createEl('button',{text:label});
  el.onclick=async()=>{el.disabled=true;try{await run();}catch(error){new Notice(String(error));}finally{el.disabled=false;}};
  return el;
}

function objectTree(host:HTMLElement,value:unknown):void {
  if(!value||typeof value!=='object'){host.createSpan({text:String(value)});return;}
  for(const [name,child] of Object.entries(value)){
    if(child&&typeof child==='object'){
      const details=host.createEl('details');details.createEl('summary',{text:`${name} (${Object.keys(child).length})`});
      details.ontoggle=()=>{if(details.open&&details.childElementCount===1)objectTree(details.createDiv(),child);};
    }else host.createDiv({text:name+' · '+String(child)});
  }
}

function grid(parent:HTMLElement,rows:Record<string,unknown>[],searchLabel:string){
  const cols=[...new Set(rows.flatMap(row=>Object.keys(row)))];
  const search=parent.createEl('input',{type:'search',placeholder:searchLabel});
  const wrap=parent.createDiv({cls:'marimo-table-scroll'}),table=wrap.createEl('table');
  const head=table.createEl('thead').createEl('tr'),body=table.createEl('tbody');
  let sort='',direction=1;
  function render(){
    body.empty();
    const list=rows.filter(row=>JSON.stringify(row).toLowerCase().includes(search.value.toLowerCase()));
    if(sort)list.sort((a,b)=>direction*String(a[sort]).localeCompare(String(b[sort]),undefined,{numeric:true}));
    for(const row of list){const tr=body.createEl('tr');for(const key of cols)tr.createEl('td',{text:typeof row[key]==='object'?JSON.stringify(row[key]):String(row[key]??'')});}
  }
  for(const key of cols)button(head.createEl('th'),key,()=>{direction=sort===key?-direction:1;sort=key;render();});
  search.oninput=render;render();
}

export function openWorkbench(plugin:MarimoPlugin,view:MarimoView,initial:Tool='versions'){
  const {app,library}=plugin,file=view.file?.path;
  if(!file)return;
  const path=file,t=plugin.t.bind(plugin);
  const modal=new Modal(app);modal.modalEl.addClass('marimo-tools');modal.titleEl.setText(view.getDisplayText());
  const nav=modal.contentEl.createDiv({cls:'marimo-tools-nav'}),panel=modal.contentEl.createDiv({cls:'marimo-tools-panel'});
  const tabs:Record<Tool,string>={versions:t('版本','History'),links:t('引用','References'),batch:t('批量编辑','Batch'),environment:t('环境','Python'),graph:t('依赖图','Graph'),data:t('数据','Data'),ai:'AI'};
  const buttons=new Map<Tool,HTMLButtonElement>();
  const check=()=>{if(view.isClosed()||view.file?.path!==path)throw new Error(t('Notebook 已切换','Notebook changed'));};
  const jump=(id:string)=>{check();modal.close();view.revealCell(id);};
  const title=(text:string)=>panel.createEl('h3',{text});
  function show(key:Tool){
    check();panel.empty();
    buttons.forEach((el,k)=>el.setAttr('aria-pressed',String(k===key)));
    const cells=view.readCells(),selected=cells.find(c=>c.id===view.selectedId);
    const label=(id:string)=>{
      const i=cells.findIndex(c=>c.id===id);
      return `${i+1} · ${library.name(path,cellKey(cells[i]?.code??''))||view.cellSource(id).trim().split('\n')[0].slice(0,40)}`;
    };
    const row=()=>panel.createDiv({cls:'marimo-tool-row'});
    if(key==='versions'){
      const actions=row(),input=actions.createEl('input',{type:'text',placeholder:t('检查点名称','Checkpoint name')});
      button(actions,t('创建检查点','Create checkpoint'),()=>{
        check();const current=view.readCells();if(!current.length)return;
        library.checkpoint(path,current,input.value.trim()||t('手动检查点','Manual checkpoint'));show(key);
      }).addClass('mod-cta');
      const history=library.versions(path);
      panel.createEl('p',{text:t('本机保留最近 30 个版本。恢复会先备份当前内容，确认后再手动保存。','Last 30 local versions. Restoring backs up your current work. Review the draft before saving.')});
      for(const entry of history){
        const details=panel.createEl('details');details.createEl('summary',{text:`${entry.label} · ${new Date(entry.time).toLocaleString()}`});
        details.ontoggle=()=>{
          if(!details.open||details.childElementCount>1)return;
          const diff=compareCells(entry.cells,view.readCells());
          details.createEl('pre',{cls:'marimo-doc',text:diff||t('与当前内容一致','No changes')});
          if(diff)button(details,t('恢复到草稿','Restore to draft'),async()=>{check();await view.restoreVersion(entry.cells);modal.close();});
        };
      }
    }else if(key==='links'){
      if(!selected){title(t('先选中一个单元格','Select a cell first'));return;}
      const digest=cellKey(selected.code),actions=row();
      const name=actions.createEl('input',{type:'text',placeholder:t('名称，如销售趋势','Cell name')});name.value=library.name(path,digest);
      button(actions,t('保存名称','Save name'),()=>{library.setName(path,digest,name.value);app.workspace.trigger('marimo-label-change');show(key);});
      title(t('引用此单元格的笔记','Notes referencing this cell'));
      const list=panel.createDiv();
      void (async()=>{
        for(const note of app.vault.getMarkdownFiles()){
          if(!list.isConnected)return;
          const cache=app.metadataCache.getFileCache(note);
          if(cache&&!cache.sections?.some(s=>s.type==='code'))continue;
          const source=await app.vault.cachedRead(note);
          for(const match of source.matchAll(/^```marimo-native\s*\n([^\n]+)\n```/gm)){
            const ref=parseReference(match[1]);
            if(ref&&library.path(ref.file)===path&&library.key(path,ref.id??ref.cell)===digest){button(list,note.path,()=>{modal.close();return app.workspace.getLeaf('tab').openFile(note);});break;}
          }
        }
        if(!list.childElementCount)list.setText(t('尚无交互引用','No interactive references'));
      })().catch(error=>list.setText(String(error)));
    }else if(key==='batch'){
      title(t('选择单元格','Select cells'));
      const actions=row();
      for(const [action,text] of [['up',t('上移','Move up')],['down',t('下移','Move down')],['copy',t('复制','Copy')],['paste',t('粘贴','Paste')],['run',t('运行','Run')],['clear',t('清空选择','Clear')]] as const){
        button(actions,text,async()=>{check();await view.batch(action);if(action==='copy')new Notice(t('已复制代码','Code copied'));show(key);});
      }
      const chosen=new Set(view.batchCells().map(c=>c.id));
      for(const cell of cells){
        const line=panel.createEl('label',{cls:'marimo-tool-row'}),box=line.createEl('input',{type:'checkbox'});
        box.checked=chosen.has(cell.id);line.createSpan({text:label(cell.id)});
        box.onchange=()=>{if(box.checked)chosen.add(cell.id);else chosen.delete(cell.id);view.chooseCells(chosen);};
      }
    }else if(key==='environment'){
      title(t('选择可信的 Python 解释器','Select a trusted Python interpreter'));
      const select=panel.createEl('select');
      for(const candidate of interpreters(plugin.getPythonPath(),plugin.defaultPython()))select.createEl('option',{value:candidate,text:candidate});
      const input=panel.createEl('input',{type:'text'});input.value=select.value;
      select.onchange=()=>{input.value=select.value;};
      const result=panel.createEl('pre',{cls:'marimo-doc'}),actions=row();
      const validate=async()=>{
        const python=input.value.trim();result.setText(t('检测中…','Checking…'));
        try{
          const info=await probe(python,cells.map(c=>c.code).join('\n# %%\n'));
          result.setText(`Python ${info.python} · marimo ${info.marimo} · Ruff ${info.ruff}\n`+t('未检测到的模块：','Missing modules: ')+(info.missing.join(', ')||t('无','None')));
          if(!info.python.startsWith('3.12.')||info.marimo!=='0.25.2')throw new Error('Requires Python 3.12 + marimo 0.25.2');
          return python;
        }catch(error){result.appendText('\n'+String(error));throw error;}
      };
      button(actions,t('检测依赖','Check dependencies'),validate);
      button(actions,t('用于下次连接','Use on next connection'),async()=>{const python=await validate();plugin.settings.pythonPath=python;await plugin.saveData(plugin.settings);new Notice(t('已保存，请断开后重新连接。','Saved. Disconnect and reconnect.'));});
    }else if(key==='graph'){
      const edges=graphEdges(view.currentCellDeps());
      if(!edges.length)title(t('运行后显示单元格之间的变量依赖','Run dependent cells to see their edges'));
      const graph=panel.createDiv({cls:'marimo-graph'});
      for(const edge of edges){
        const line=graph.createDiv();line.toggleClass('is-related',edge.from===selected?.id||edge.to===selected?.id);
        button(line,label(edge.from),()=>jump(edge.from));line.createSpan({text:`─ ${edge.name} →`});button(line,label(edge.to),()=>jump(edge.to));
      }
    }else if(key==='data'){
      title(t('展开变量或预览数据表','Inspect a variable or data frame'));
      const list=panel.createEl('select');
      for(const item of view.currentVariables())list.createEl('option',{text:`${item.name} · ${item.datatype??''}`,value:item.name});
      const output=panel.createDiv();
      const inspect=button(panel,t('查看前 100 项','Inspect first 100 items'),async()=>{
        check();const result=await view.inspectValue(list.value);output.empty();output.createEl('h4',{text:result.type});
        if(Array.isArray(result.data)&&result.data.length&&result.data.every(x=>x&&typeof x==='object'&&!Array.isArray(x)))grid(output,result.data,t('搜索表格','Search table'));
        else objectTree(output,result.data);
      });output.before(inspect);inspect.disabled=!list.value;
    }else{
      const settings=plugin.settings;
      if(!settings.aiBaseUrl||!settings.aiApiKey){title(t('请先配置 AI 端点和密钥','Configure an AI endpoint and key first'));return;}
      const note=panel.createEl('pre',{cls:'marimo-doc'});
      button(panel,t('选择一篇参考笔记','Choose a reference note'),()=>{
        new class extends FuzzySuggestModal<TFile>{
          getItems(){return app.vault.getMarkdownFiles();}
          getItemText(file:TFile){return file.path;}
          async onChooseItem(file:TFile){note.setText(selectedContext(file.path,await app.vault.cachedRead(file)));}
        }(app).open();
      });
      const prompt=panel.createEl('textarea');prompt.placeholder=t('根据笔记设计实验，或解释运行结果','Design an experiment or explain these results');
      const context=panel.createEl('textarea');context.value=selected?.code??'';
      button(panel,t('附加变量预览','Include variable previews'),()=>{
        context.value+='\n'+view.currentVariables().map(v=>`${v.name} (${v.datatype}): ${v.value??''}`).join('\n').slice(0,6000);
      });
      panel.createEl('p',{text:t('发送前检查选中笔记摘录、问题和代码。发送到 ','Review the excerpt, question and code before sending to ')+settings.aiBaseUrl});
      const answer=panel.createEl('pre',{cls:'marimo-doc'});
      button(panel,t('发送并预览','Send and preview'),async()=>{
        if(!prompt.value.trim())return;
        answer.setText(await chatWithAI({baseUrl:settings.aiBaseUrl,apiKey:settings.aiApiKey,model:settings.aiModel||'gpt-4o-mini'},[],prompt.value,note.textContent+'\n'+context.value));
      });
      button(panel,t('复制回答到剪贴板','Copy answer for notes'),()=>navigator.clipboard.writeText(answer.textContent??''));
      button(panel,t('插入 Python 草稿','Insert Python draft'),async()=>{
        check();const code=answer.textContent?.match(/```(?:python|py)\s*\n([\s\S]*?)```/i)?.[1];
        if(!code||!view.canShare())throw new Error(t('需运行内核并获得 Python 代码块。','Requires a running kernel and a fenced Python answer.'));
        await view.insertGeneratedCell(code.trim(),false);modal.close();
      });
    }
  }
  for(const key of Object.keys(tabs) as Tool[])buttons.set(key,button(nav,tabs[key],()=>show(key)));
  modal.open();show(initial);
}
