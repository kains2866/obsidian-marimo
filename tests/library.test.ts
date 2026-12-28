import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Library,compareCells,batchMove} from '../src/library.ts';
import {cellKey} from '../src/notebook-links.ts';

const cells=['a','b','c','d'].map(id=>({id,code:id+'=1'}));
test('reusing a renamed path isolates checkpoints across restarts and chained moves',t=>{
  const dir=mkdtempSync(join(tmpdir(),'marimo-'));t.after(()=>rmSync(dir,{recursive:true}));
  const lib=new Library(dir);
  lib.checkpoint('a.py',cells,'original');lib.rename('a.py','b.py');lib.rename('b.py','c.py');
  lib.checkpoint('a.py',cells.slice(1),'replacement');
  const next=new Library(dir);
  assert.deepEqual(next.versions('c.py').map(v=>v.label),['original']);
  assert.deepEqual(next.versions('a.py').map(v=>v.label),['replacement']);
  assert.equal(next.path('a.py'),'a.py');assert.equal(next.path('b.py'),'c.py');
});
test('relink invalidates the old snapshot even when the notebook source is unchanged',t=>{
  const dir=mkdtempSync(join(tmpdir(),'marimo-'));t.after(()=>rmSync(dir,{recursive:true}));
  const lib=new Library(dir),file='x.py',key=lib.reference(file,'a=1');
  lib.cache(file,key,{source:'same',text:'old',time:1});lib.relink(file,key,cellKey('b=1'));
  assert.equal(new Library(dir).snapshot(file,key),undefined);
  lib.cache(file,key,{source:'same',text:'new',time:2});
  assert.equal(lib.snapshot(file,key)?.text,'new');
  lib.relink(file,key,cellKey('a=1'));assert.equal(lib.snapshot(file,key),undefined);
});
test('a recreated file starts without the old file’s snapshots, labels or history',t=>{
  const dir=mkdtempSync(join(tmpdir(),'marimo-'));t.after(()=>rmSync(dir,{recursive:true}));
  const lib=new Library(dir),key=cellKey('a=1');
  lib.setName('a.py',key,'original');lib.cache('a.py',key,{text:'1',source:'a',time:1});
  lib.checkpoint('a.py',cells,'old');lib.rename('a.py','b.py');
  const next=new Library(dir);next.created('a.py');next.created('a.py');
  assert.equal(next.snapshot('a.py',key),undefined);assert.equal(next.name('a.py',key),'');
  assert.deepEqual(next.versions('a.py'),[]);assert.equal(next.snapshot('b.py',key)?.text,'1');
  assert.equal(next.name('b.py',key),'original');assert.equal(next.versions('b.py')[0].label,'old');
});
test('saved edits, names and file moves preserve links and snapshots across restarts',t=>{
  const dir=mkdtempSync(join(tmpdir(),'marimo-'));t.after(()=>rmSync(dir,{recursive:true}));
  const lib=new Library(dir),a=cellKey('a=1');
  const stable=lib.reference('x.py','a=1');
  lib.setName('x.py',a,'Profit');lib.cache('x.py',a,{text:'42',source:'v1',time:1});
  lib.saved('x.py',cells,[cells[1],{id:'a',code:'a=2'}]);lib.rename('x.py','new/x.py');
  const next=new Library(dir);assert.equal(next.path('x.py'),'new/x.py');
  assert.equal(next.key('x.py',stable),cellKey('a=2'));
  assert.equal(next.key('x.py',a),cellKey('a=2'));assert.equal(next.name('new/x.py',cellKey('a=2')),'Profit');
  assert.equal(next.snapshot('new/x.py',a)?.text,'42');assert.equal(next.snapshot('new/x.py',a)?.source,'v1');
  next.saved('new/x.py',[{id:'a',code:'a=2'}],cells);assert.equal(next.key('x.py',a),a);
});
test('checkpoints retain distinct revisions, diff marks changes and deletions',t=>{
  const dir=mkdtempSync(join(tmpdir(),'marimo-'));t.after(()=>rmSync(dir,{recursive:true}));
  const lib=new Library(dir);lib.checkpoint('x.py',cells,'v1');lib.checkpoint('x.py',cells.slice(1),'v2');
  assert.equal(lib.versions('x.py')[1].cells.length,4);
  assert.match(compareCells(cells,[{id:'a',code:'a=2'}]),/\+ a=2/);assert.match(compareCells(cells,[]),/- b=1/);
});
test('multi selection moves as a stable group without mutating input',()=>{
  assert.equal(batchMove(cells,new Set(['b','d']),-1).map(c=>c.id).join(''),'badc');
  assert.equal(batchMove(cells,new Set(['a','b']),1).map(c=>c.id).join(''),'cabd');
  assert.equal(cells[0].id,'a');
});
