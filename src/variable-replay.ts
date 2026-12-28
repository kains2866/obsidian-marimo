/** marimo sends complete declarations but only the latest cell's values. */
export class VariableReplay {
  private entries=new Map<string,Record<string,unknown>>();

  update(op:'variables'|'variable-values',variables:unknown):void {
    if(!Array.isArray(variables))return;
    const names=new Set<string>();
    for(const entry of variables){
      if(typeof entry?.name!=='string')continue;
      if(op==='variable-values')this.entries.set(entry.name,entry);
      else names.add(entry.name);
    }
    if(op==='variables')for(const name of this.entries.keys())if(!names.has(name))this.entries.delete(name);
  }

  values(){return [...this.entries.values()];}
}
