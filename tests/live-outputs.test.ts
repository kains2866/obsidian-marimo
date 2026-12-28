import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveOutputs} from '../src/live-outputs.ts';

test('shared outputs replay once, isolate cells, and revoke old widget handlers',()=>{
  const outputs=new LiveOutputs(),seen:unknown[]=[],guards:(()=>boolean)[]=[];
  outputs.publish('a',42);
  const off=outputs.observe('a',(value,valid)=>{seen.push(value);guards.push(valid);},()=>seen.push('end'));
  outputs.publish('b',100);
  assert.ok(guards[0]());
  outputs.publish('a',43);
  assert.ok(!guards[0]()&&guards[1]());
  off();outputs.publish('a',44);
  assert.ok(!guards[1]());assert.deepEqual(seen,[42,43]);
});
test('clear invalidates one output, reset ends all viewers and drops old data',()=>{
  const outputs=new LiveOutputs(),seen:unknown[]=[];
  outputs.observe('a',v=>seen.push(v),()=>seen.push('end'));
  outputs.publish('a',1);outputs.clear('a');outputs.publish('a',2);
  outputs.reset();outputs.reset();
  outputs.observe('a',v=>seen.push(v),()=>{});
  assert.deepEqual(seen,[undefined,1,undefined,2,'end',undefined]);
});
test('editing revokes listeners but retains unrelated results for a new reference',()=>{
  const outputs=new LiveOutputs();let valid=()=>false,ends=0,replay:unknown;
  outputs.publish('a','ready');
  const old=outputs.observe('a',(_,guard)=>{valid=guard;},()=>{ends++;});
  outputs.detach();assert.equal(ends,1);assert.ok(!valid());
  outputs.observe('a',v=>{replay=v;},()=>{});old();
  assert.equal(replay,'ready');outputs.publish('a','new');assert.equal(replay,'new');
});
