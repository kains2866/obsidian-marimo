import test from 'node:test';
import assert from 'node:assert/strict';
import {callAt,diagnose,probe,graphEdges,selectedContext} from '../src/notebook-tools.ts';
import {chatWithAI} from '../src/ai.ts';
test('function help finds nearest open call',()=>{
  assert.equal(callAt('result = math.sqrt(sum(xx), '),'math.sqrt');
  assert.equal(callAt('print'),'print');assert.equal(callAt('x[0]'),null);
});
test('static diagnostics report lines without running the document',async()=>{
  assert.equal((await diagnose('python3','raise RuntimeError()\nif :'))?.line,2);
  assert.equal(await diagnose('python3','raise RuntimeError()'),null);
  assert.ok((await probe('python3','import sys\nimport missing_package_8828')).missing.includes('missing_package_8828'));
});
test('dependency edges connect declaring and consuming cells',()=>{
  assert.deepEqual(graphEdges(new Map([['x',{inputs:[],outputs:['v']}],['y',{inputs:['v'],outputs:[]}]])),[{from:'x',to:'y',name:'v'}]);
});
test('AI receives only selected excerpts within the size limit',()=>{
  const context=selectedContext('one.md','---\nkey: private\n---\nexample'+'a'.repeat(15000));
  assert.ok(context.includes('example')&&!context.includes('private')&&context.length<13000);
});
test('the reference-note workflow sends the preview to a mock provider and returns a draft',async()=>{
  let payload='';const context=selectedContext('demo.md','---\nsecret: hidden\n---\ncoffee experiment');
  const answer=await chatWithAI({baseUrl:'https://mock.invalid',apiKey:'test',model:'test'},[],'Design a test',context,{fetchImpl:async(_,init)=>{
    payload=String(init?.body);return Response.json({choices:[{message:{content:'```python\nprint(42)\n```'}}]});
  }});
  assert.ok(payload.includes('coffee experiment')&&!payload.includes('hidden'));assert.match(answer,/print\(42\)/);
});
