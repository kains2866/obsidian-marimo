import test from 'node:test';
import assert from 'node:assert/strict';
import {snapshotText, snapshotPath, rasterBytes, saveSnapshot} from '../src/snapshot.ts';
import type {Vault} from 'obsidian';

test('output cannot close the literal block and activate another plugin',()=>{
  const output='```\n```dataviewjs\nalert(1)\n```\n`````\n![[secret]]';
  assert.equal(snapshotText(output),'``````text\n'+output+'\n``````\n\n^marimo-result\n');
  assert.throws(()=>snapshotText('  '));
});
test('mixed and interactive outputs cannot silently become a partial snapshot',async()=>{
  for(const mixed of [true,false]) {
    const display={querySelector:(key:string)=>key==='img'?{}:key.includes('.marimo-native-widget')&&!mixed?{}:null,
      querySelectorAll:()=>[{},{}],textContent:'caption'};
    const output={querySelector:()=>display,querySelectorAll:()=>[]} as unknown as HTMLElement;
    await assert.rejects(saveSnapshot({} as Vault,'a.py',1,output),/Unsupported/);
  }
});
test('each capture has a unique, embeddable basename in the notebook folder',()=>{
  const path=snapshotPath('模型/my #1 [test].py',2,'md');
  assert.match(path,/^模型\/my -1 -test- - 2 - [\dT-]+-[a-f0-9]+\.md$/);
  assert.notEqual(path,snapshotPath('模型/my #1 [test].py',2,'md'));
  assert.doesNotMatch(snapshotPath('a.py',1,'png'),/\//);
});
test('only raster content with a matching signature may be saved',()=>{
  assert.equal(rasterBytes('data:image/png;base64,iVBORw0KGgo=').extension,'png');
  for(const value of ['https://example.org/image.png','data:image/svg+xml;base64,AAAA','data:image/png;base64,PHN2Zz4='])
    assert.throws(()=>rasterBytes(value));
});
