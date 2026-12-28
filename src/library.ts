import {mkdirSync,readFileSync,renameSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {Cell} from './protocol';
import {cellKey} from './notebook-links.ts';
import {parseMarkdownCell,encodeMarkdownCell} from './markdown-cell.ts';

export interface Snapshot {source:string;time:number;text:string;image?:string}
interface Version {cells:Cell[];label:string;time:number}
interface Index {paths:Record<string,string>;keys:Record<string,Record<string,string>>;names:Record<string,Record<string,string>>;folders:Record<string,string>}

/** Local to the vault, outside its sync tree. Only digests become filenames. */
export class Library {
  private root:string;
  private index:Index;
  constructor(root:string){
    this.root=root;
    this.index=this.read('index',{paths:{},keys:{},names:{},folders:{}});
  }
  private read<T>(name:string,fallback:T):T {
    const path=join(this.root,name+'.json');
    if(!existsSync(path))return fallback;
    try{return JSON.parse(readFileSync(path,'utf8')) as T;}catch{return fallback;}
  }
  private write(name:string,data:unknown):void {
    mkdirSync(this.root,{recursive:true,mode:0o700});
    const temp=join(this.root,randomUUID()+'.tmp');
    writeFileSync(temp,JSON.stringify(data),{mode:0o600});renameSync(temp,join(this.root,name+'.json'));
  }
  path(file:string):string{return this.index.paths[file]??file;}
  private folder(file:string):string{return this.index.folders[this.path(file)]??cellKey(this.path(file));}
  /** A real file at a former path must never inherit the moved file's storage. */
  created(file:string):void {
    if(!this.index.paths[file])return;
    delete this.index.paths[file];
    this.index.folders[file]=cellKey(randomUUID());
    this.write('index',this.index);
  }
  rename(old:string,next:string):void {
    if(old===next)return;
    this.created(old);
    const folder=this.folder(old);
    for(const [path,value] of Object.entries(this.index.paths))if(value===old)this.index.paths[path]=next;
    delete this.index.paths[next];this.index.paths[old]=next;this.index.folders[next]=folder;
    this.write('index',this.index);
  }
  key(file:string,key:string):string{return this.index.keys[this.folder(file)]?.[key]??key;}
  reference(file:string,code:string):string {
    const keys=this.index.keys[this.folder(file)]??={},digest=cellKey(code);
    const id=cellKey(randomUUID());keys[id]=digest;this.write('index',this.index);return id;
  }
  name(file:string,key:string):string{return this.index.names[this.folder(file)]?.[this.key(file,key)]??'';}
  setName(file:string,key:string,name:string):void {
    (this.index.names[this.folder(file)]??={})[this.key(file,key)]=name.trim().slice(0,80);this.write('index',this.index);
  }
  relink(file:string,original:string,next:string):void {
    if(this.key(file,original)===next)return;
    rmSync(join(this.root,cellKey(this.folder(file)+original)+'.json'),{force:true});
    (this.index.keys[this.folder(file)]??={})[original]=next;this.write('index',this.index);
  }
  saved(file:string,before:Cell[],after:Cell[]):void {
    const folder=this.folder(file),keys=this.index.keys[folder]??={},names=this.index.names[folder]??={};
    const fresh=new Map(after.map(c=>[c.id,cellKey(c.code)]));
    const old=before.map(c=>cellKey(c.code));
    const changes=new Map<string,string>();
    before.forEach((cell,i)=>{
      const next=fresh.get(cell.id);
      if(next&&next!==old[i]&&old.indexOf(old[i])===old.lastIndexOf(old[i])){
        changes.set(old[i],next);
        const md=parseMarkdownCell(cell.code);
        if(md)changes.set(cellKey(encodeMarkdownCell(md.markdown,md.prefix==='f'?'f':'')),next);
      }
    });
    const prior={...keys};
    for(const [from,to] of changes){
      if(!(from in prior))keys[from]=to;
      if(names[from])names[to]=names[from];
    }
    for(const [from,to] of Object.entries(prior))keys[from]=changes.get(to)??to;
    if(changes.size)this.write('index',this.index);
  }
  cache(file:string,key:string,shot:Snapshot):void {
    if(shot.image&&shot.image.length>4_000_000)return;
    this.write(cellKey(this.folder(file)+key),{...shot,text:shot.text.slice(0,64000)});
  }
  snapshot(file:string,key:string):Snapshot|undefined {return this.read(cellKey(this.folder(file)+key),undefined);}
  versions(file:string):Version[]{return this.read(this.folder(file),[]);}
  checkpoint(file:string,cells:Cell[],label:string):void {
    this.created(file);
    const versions=this.versions(file);
    versions.unshift({cells,label,time:Date.now()});this.write(this.folder(file),versions.slice(0,30));
  }
}

export function compareCells(before:Cell[],after:Cell[]):string {
  const lines:string[]=[];
  for(let i=0;i<Math.max(before.length,after.length);i++){
    const a=before[i],b=after[i];
    if(a?.code===b?.code&&JSON.stringify(a?.config)===JSON.stringify(b?.config))continue;
    lines.push(`@@ ${i+1} @@`);
    for(const [cell,prefix] of [[a,'- '],[b,'+ ']] as const)if(cell){
      lines.push(...cell.code.split('\n').map(line=>prefix+line));
      if(JSON.stringify(a?.config)!==JSON.stringify(b?.config))lines.push(prefix+JSON.stringify(cell.config??{}));
    }
  }
  return lines.join('\n');
}

export function batchMove(cells:Cell[],ids:Set<string>,direction:1|-1):Cell[]{
  const ordered=direction===1?[...cells].reverse():[...cells];
  for(let i=1;i<ordered.length;i++)if(ids.has(ordered[i].id)&&!ids.has(ordered[i-1].id)){
    [ordered[i-1],ordered[i]]=[ordered[i],ordered[i-1]];
  }
  return direction===1?ordered.reverse():ordered;
}
