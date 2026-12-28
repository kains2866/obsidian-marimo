import {createHash} from 'node:crypto';
import {parseMarkdownCell,encodeMarkdownCell} from './markdown-cell.ts';
import type {Cell} from './protocol';

export function adjacent(cells:Cell[],selected:string|null,step:1|-1):string|null {
  const index=cells.findIndex(cell=>cell.id===selected);
  const next=index<0?(step===1?0:cells.length-1):index+step;
  return cells[next]?.id??null;
}

export function previewCount(queue:Cell[],target:string):number {
  return queue.findIndex(cell=>cell.id===target)+1;
}

// The runtime may assign new IDs after a restart. Never guess by position.
export function cellKey(code:string):string {
  return createHash('sha256').update(code.replace(/\r\n?/g,'\n').trimEnd()).digest('hex');
}

export function resolveCell(cells:Cell[],key:string):string|null {
  const matches=cells.filter(cell=>{
    if(cellKey(cell.code)===key)return true;
    const md=parseMarkdownCell(cell.code);
    return md&&cellKey(encodeMarkdownCell(md.markdown,md.prefix==='f'?'f':''))===key;
  });
  return matches.length===1?matches[0].id:null;
}

function linkable(path:string):boolean {
  return path.length>0 && !/[\x00-\x1f\[\]#^|`:\\<>]/.test(path) &&
    path.split('/').every(part=>!!part && part.trim()===part && !part.startsWith('.'));
}

export interface Reference {file:string;cell:string;position?:number;id?:string}
export function parseReference(source:string):Reference|null {
  try {
    const value=JSON.parse(source);
    if(typeof value?.file!=='string'||!linkable(value.file)||!value.file.endsWith('.py')||
      typeof value.cell!=='string'||!/^[0-9a-f]{64}$/.test(value.cell))return null;
    const {file,cell,position,id}=value;
    if(id!==undefined)return typeof id==='string'&&/^[0-9a-f]{64}$/.test(id)?{file,cell,id}:null;
    if(position===undefined)return {file,cell};
    return Number.isSafeInteger(position)&&position>0?{file,cell,position}:null;
  }catch{return null;}
}

function fence(file:string,cell:string,position?:number,id?:string):string {
  const json=JSON.stringify({file,cell,position,id});
  if(!parseReference(json))throw new Error('Invalid notebook path or cell reference');
  return '```marimo-native\n'+json+'\n```';
}

export function referenceBlock(file:string,cell:string,id?:string):string {
  return `[[${file}]]\n\n${fence(file,cell,undefined,id)}`;
}

export function companion(file:string,cells:Cell[]):string {
  if(!linkable(file))throw new Error('Unsupported characters in notebook path');
  const links=new Set<string>();
  const keys=cells.map(cell=>cellKey(cell.code));
  const seen=new Set<string>(),duplicates=new Set<string>();
  for(const key of keys){if(seen.has(key))duplicates.add(key);seen.add(key);}
  const blocks:string[]=[];
  cells.forEach(({code},index)=>{
    const markdown=parseMarkdownCell(code)?.markdown;
    if(markdown)for(const match of markdown.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
      const target=match[1].split(/[|#]/)[0].trim();
      if(linkable(target)&&target!==file)links.add(`[[${target}]]`);
    }
    if(code.trim()&&!duplicates.has(keys[index]))blocks.push(fence(file,keys[index],index+1));
  });
  return [`---\nmarimo: ${JSON.stringify(`[[${file}]]`)}\ntags: [marimo]\n---`,`[[${file}]]`,...links,...blocks].join('\n\n')+'\n';
}

export function backlinks(resolved:Record<string,Record<string,number>>,file:string):string[] {
  return Object.keys(resolved).filter(source=>resolved[source][file]>0).sort();
}
