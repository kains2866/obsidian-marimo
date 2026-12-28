/** Chart engines are pinned npm dependencies bundled into main.js, never CDN scripts. */
export interface PlotlyRenderer {
  toImage?(target:HTMLElement,options:{format:'png'}):Promise<string>;
  newPlot(target:HTMLElement,figure:unknown,config?:unknown):Promise<unknown>;
}
export type VegaRenderer=(target:HTMLElement,spec:unknown,options?:unknown)=>Promise<unknown>;
const exporters=new WeakMap<HTMLElement,()=>Promise<string>>();
function palette(target:HTMLElement){
  const win=target.ownerDocument?.defaultView;
  if(!win)return;
  const css=win.getComputedStyle(target);
  const token=(name:string)=>css.getPropertyValue(name).trim();
  return {background:token('--background-primary'),text:token('--text-normal'),grid:token('--background-modifier-border')};
}

export async function chartPng(target:HTMLElement):Promise<string> {
  const exportImage=exporters.get(target);
  if(!exportImage)throw new Error('Chart not ready');
  return exportImage();
}

async function loadPlotly():Promise<PlotlyRenderer> {
  const module=await import('plotly.js-dist-min');
  return module.default;
}
async function loadVega():Promise<VegaRenderer> {
  const module=await import('vega-embed');
  return module.default as unknown as VegaRenderer;
}
function renderFailure(host:HTMLElement,kind:string):void {
  const note=document.createElement('div');
  note.className='marimo-native-widget-note';
  note.textContent=`${kind} 图表渲染失败。/${kind} chart could not be rendered.`;
  host.append(note);
}
export async function renderPlotly(host:HTMLElement,spec:unknown,load:()=>Promise<PlotlyRenderer>=loadPlotly):Promise<void> {
  const target=document.createElement('div');
  target.className='marimo-native-chart';host.append(target);
  try {
    const plotly=await load();
    if(!target.isConnected)return;
    const colors=palette(target);
    if(colors&&spec&&typeof spec==='object'&&!Array.isArray(spec)){
      const figure=spec as {layout?:Record<string,unknown>};
      spec={...figure,layout:{paper_bgcolor:colors.background,plot_bgcolor:colors.background,font:{color:colors.text},...figure.layout}};
    }
    await plotly.newPlot(target,spec,{responsive:true});
    if(plotly.toImage)exporters.set(target,()=>plotly.toImage!(target,{format:'png'}));
  }catch{if(target.isConnected)renderFailure(host,'Plotly');}
}
export async function renderVega(host:HTMLElement,spec:unknown,load:()=>Promise<VegaRenderer>=loadVega):Promise<void> {
  const target=document.createElement('div');
  target.className='marimo-native-chart';host.append(target);
  try {
    const embed=await load();
    if(!target.isConnected)return;
    const colors=palette(target);
    const config=colors?{background:colors.background,axis:{labelColor:colors.text,titleColor:colors.text,gridColor:colors.grid,domainColor:colors.grid},legend:{labelColor:colors.text,titleColor:colors.text},title:{color:colors.text}}:undefined;
    const result=await embed(target,spec,{actions:false,config}) as {view?:{toImageURL(format:string):Promise<string>}};
    const view=result?.view;
    if(view)exporters.set(target,()=>view.toImageURL('png'));
  }catch{if(target.isConnected)renderFailure(host,'Vega');}
}
