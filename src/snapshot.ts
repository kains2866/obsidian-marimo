import {randomUUID} from 'node:crypto';
import type {Vault} from 'obsidian';
import {chartPng} from './chart-embed.ts';

export function snapshotText(text:string):string {
  if(!text.trim())throw new Error('Empty output');
  // Even a complete executable Markdown fence in stdout must remain literal.
  let length=3;
  for(const match of text.matchAll(/`+/g))length=Math.max(length,match[0].length+1);
  const fence='`'.repeat(length);
  return `${fence}text\n${text}\n${fence}\n\n^marimo-result\n`;
}

export function snapshotPath(source:string,position:number,extension:string):string {
  const start=source.lastIndexOf('/')+1;
  const name=Array.from(source.slice(start).replace(/\.py$/i,'').replace(/[^\p{L}\p{M}\p{N} _-]/gu,'-')).slice(0,48).join('');
  const stamp=new Date().toISOString().slice(0,19).replace(/:/g,'');
  return `${source.slice(0,start)}${name} - ${position} - ${stamp}-${randomUUID().slice(0,8)}.${extension}`;
}

export function rasterBytes(url:string) {
  const match=/^data:image\/(png|jpeg|gif|webp);base64,([a-zA-Z0-9+/]+=*)$/.exec(url);
  if(!match)throw new Error('Expected a local raster image');
  const bytes=Buffer.from(match[2],'base64');
  const extension=match[1];
  const signatures:Record<string,string>={png:'89504e470d0a1a0a',jpeg:'ffd8ff',gif:'47494638',webp:'52494646'};
  if(!bytes.subarray(0,8).toString('hex').startsWith(signatures[extension]) ||
    (extension==='webp'&&bytes.toString('ascii',8,12)!=='WEBP'))throw new Error('Unexpected image format');
  return {extension,bytes:Uint8Array.from(bytes).buffer};
}

export async function saveSnapshot(vault:Vault,source:string,position:number,output:HTMLElement) {
  const display=output.querySelector<HTMLElement>('.marimo-native-display');
  const chart=display?.querySelector<HTMLElement>('.marimo-native-chart');
  const image=display?.querySelector<HTMLImageElement>('img');
  if(!chart && (display?.querySelector('.marimo-native-widget, input, textarea, select, button') ||
    (image && (display!.querySelectorAll('img').length!==1 || display!.textContent?.trim())))) {
    throw new Error('Unsupported interactive or mixed output');
  }
  if(chart||image) {
    const url=chart?await chartPng(chart):image?.getAttribute('src');
    if(!url)throw new Error('Image unavailable');
    const {extension,bytes}=rasterBytes(url);
    return vault.createBinary(snapshotPath(source,position,extension),bytes);
  }
  // Never serialize widget state, stdin, HTML attributes or editor contents.
  const text=Array.from(output.querySelectorAll<HTMLElement>('.marimo-native-console > pre.marimo-native-text')).map(el=>el.textContent);
  const result=display?.querySelector<HTMLElement>(':scope > .marimo-native-text, :scope > .marimo-native-html');
  if(result)text.push(result.innerText);
  return vault.create(snapshotPath(source,position,'md'),snapshotText(text.join('\n')));
}
