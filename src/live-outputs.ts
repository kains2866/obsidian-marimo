type Render=(value:unknown,valid:()=>boolean)=>void;
interface Observer {render:Render;end:()=>void}

/** One owner per notebook. A new frame revokes callbacks from the previous DOM. */
export class LiveOutputs {
  private frames=new Map<string,{value:unknown}>();
  private observers=new Map<string,Set<Observer>>();

  private draw(id:string,observer:Observer):void {
    const frame=this.frames.get(id);
    observer.render(frame?.value,()=>!!frame&&this.frames.get(id)===frame&&!!this.observers.get(id)?.has(observer));
  }

  observe(id:string,render:Render,end:()=>void):()=>void {
    const observer={render,end};
    const group=this.observers.get(id)??new Set<Observer>();
    this.observers.set(id,group);group.add(observer);
    const off=()=>{group.delete(observer);if(!group.size&&this.observers.get(id)===group)this.observers.delete(id);};
    try{this.draw(id,observer);}catch(error){off();throw error;}
    return off;
  }

  publish(id:string,value:unknown):void {
    if(value===undefined)this.frames.delete(id);
    else this.frames.set(id,{value});
    for(const observer of this.observers.get(id)??[])this.draw(id,observer);
  }

  clear(id:string):void {this.publish(id,undefined);}

  detach():void {
    if(!this.observers.size)return;
    const previous=this.observers;
    this.observers=new Map();
    for(const group of previous.values())for(const observer of group)observer.end();
  }

  reset():void {this.frames.clear();this.detach();}
}
