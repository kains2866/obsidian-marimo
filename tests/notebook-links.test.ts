import test from 'node:test';
import assert from 'node:assert/strict';
import {adjacent,previewCount,cellKey,resolveCell,parseReference,referenceBlock,companion,backlinks} from '../src/notebook-links.ts';

const cells=[{id:'a',code:'a = 1'},{id:'b',code:'a + 1'}];
test('background kernel accepts editor-normalized Markdown references',()=>{
  assert.equal(resolveCell([{id:'result',code:'mo.md(f"""\n# {x}\n""")'}],cellKey('mo.md(f"""# {x}""")')),'result');
});
test('navigation starts at an edge, never wraps, and only drains to the jump target',()=>{
  assert.equal(adjacent(cells,null,1),'a');
  assert.equal(adjacent(cells,null,-1),'b');
  assert.equal(adjacent(cells,'a',-1),null);
  assert.equal(adjacent(cells,'b',1),null);
  assert.equal(adjacent(cells,'b',-1),'a');
  assert.equal(previewCount(cells,'a'),1);
  assert.equal(previewCount(cells,'x'),0);
});
test('cell references survive order and id changes, refuse duplicates or changed code',()=>{
  const key=cellKey('a = 1\r\n');
  assert.equal(resolveCell([cells[1],{...cells[0],id:'c'}],key),'c');
  assert.equal(resolveCell([...cells,cells[0]],key),null);
  assert.equal(resolveCell([cells[1]],key),null);
  assert.equal(resolveCell(cells,cellKey('a = 2')),null);
});
test('generated embeds include an indexable backlink, no Python, and a strict vault-relative target',()=>{
  const file='学习/实验.py',cell=cellKey(cells[1].code);
  const md=referenceBlock(file,cell);
  assert.ok(md.startsWith('[[学习/实验.py]]'));
  assert.ok(!md.includes('a + 1'));
  assert.deepEqual(parseReference(md.split('\n').at(-2)!),{file,cell});
  for(const path of ['../a.py','/a.py','x/../a.py','C:\\a.py','x.md','.obsidian/x.py','x\n```a.py','x]] [[y.py'])
    assert.equal(parseReference(JSON.stringify({file:path,cell})),null);
  assert.equal(parseReference('oops'),null);
  assert.equal(parseReference(JSON.stringify({file,cell:'1'})),null);
});
test('companion indexes only plain note links, keeps code and embeds out of prose',()=>{
  const note=companion('lab.py',[...cells,{id:'md',code:'mo.md(r"""[[Topic|alias]] ![[Diagram]] [[Topic]]""")'}]);
  assert.match(note,/^---\nmarimo: "\[\[lab.py\]\]"/);
  assert.equal(note.split('[[Topic]]').length,2);
  assert.ok(!note.includes('![[Diagram]]')&&!note.includes('a = 1'));
  assert.ok(note.includes('```marimo-native'));
  assert.deepEqual(parseReference(note.split('```marimo-native\n')[1].split('\n')[0]),
    {file:'lab.py',cell:cellKey('a = 1'),position:1});
  assert.equal(parseReference(JSON.stringify({file:'lab.py',cell:cellKey('a'),position:-1})),null);
  assert.ok(!note.includes('### 1'));
  assert.deepEqual(backlinks({'one.md':{'lab.py':1},'two.md':{'else.py':1}},'lab.py'),['one.md']);
});
