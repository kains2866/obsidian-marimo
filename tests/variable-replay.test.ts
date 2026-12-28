import test from 'node:test';
import assert from 'node:assert/strict';
import {VariableReplay} from '../src/variable-replay.ts';

test('replay merges incremental values, replaces stale values and prunes deleted names',()=>{
  const replay=new VariableReplay();
  replay.update('variables',[{name:'a'},{name:'b'},{name:'c'}]);
  replay.update('variable-values',[{name:'a',value:'1'},{name:'c',value:'3'}]);
  replay.update('variable-values',[{name:'b',value:'2'}]);
  replay.update('variable-values',[{name:'a',value:'4'}]);
  replay.update('variables',[{name:'a'},{name:'b'}]);
  assert.deepEqual(replay.values(),[{name:'a',value:'4'},{name:'b',value:'2'}]);
});
