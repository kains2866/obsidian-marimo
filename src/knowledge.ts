import {FuzzySuggestModal,Notice,TFile} from 'obsidian';
import type MarimoPlugin from './main';
import type {Cell} from './protocol';
import {backlinks,cellKey,companion,referenceBlock,resolveCell} from './notebook-links';

export async function copyReference(plugin:MarimoPlugin,file:string,cells:Cell[],id:string):Promise<void> {
  const code=cells.find(cell=>cell.id===id)?.code;
  if(!code?.trim()||resolveCell(cells,cellKey(code))!==id){
    new Notice(plugin.t('需要一个非空且源码唯一的单元格。','Choose a nonempty cell with unique source.'));return;
  }
  try {
    await navigator.clipboard.writeText(referenceBlock(file,cellKey(code),plugin.library.reference(file,code)));
    new Notice(plugin.t('单元格引用已复制，粘贴到笔记即可。','Cell reference copied. Paste into a note.'));
  }catch(error){new Notice(String(error));}
}

export async function openCompanion(plugin:MarimoPlugin,file:string,cells:Cell[]):Promise<void> {
  const {vault,workspace,metadataCache}=plugin.app;
  const path=file+'.md';
  try {
    const note=vault.getAbstractFileByPath(path);
    if(note){
      if(!(note instanceof TFile)||metadataCache.getFileCache(note)?.frontmatter?.marimo!==`[[${file}]]`){
        new Notice(plugin.t('已有同名文件，未覆盖。','A different file already exists at ')+path);return;
      }
    }
    const target=note??await vault.create(path,companion(file,cells));
    const existing=workspace.getLeavesOfType('markdown').find(leaf=>leaf.getViewState().state?.file===path);
    if(existing){await workspace.revealLeaf(existing);workspace.setActiveLeaf(existing,{focus:true});}
    else await workspace.getLeaf('tab').openFile(target,{state:{mode:'preview'}});
  }catch(error){new Notice(String(error));}
}

export function showBacklinks(plugin:MarimoPlugin,file:string):void {
  const {metadataCache,workspace}=plugin.app;
  const paths=backlinks(metadataCache.resolvedLinks,file);
  if(!paths.length){new Notice(plugin.t('还没有笔记链接到这个 Notebook。','No notes link to this notebook yet.'));return;}
  const picker=new class extends FuzzySuggestModal<string>{
    getItems(){return paths;}
    getItemText(path:string){return path;}
    onChooseItem(path:string){void workspace.openLinkText(path,file,'tab');}
  }(plugin.app);
  picker.setPlaceholder(plugin.t('搜索反向链接','Search backlinks'));
  picker.open();
}
