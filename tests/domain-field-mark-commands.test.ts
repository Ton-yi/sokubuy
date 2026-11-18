import assert from 'node:assert/strict';
import { test } from 'node:test';
import { availableFieldMarkCommands, defaultFieldMarkCommands, expandFieldMarkCommand, parseFieldMarkCommandSnapshot,
  validateFieldMarkCommands } from '../src/lib/field-mark-commands.ts';

test('quick mark defaults and caret follow the field template in UTF-16 units', () => {
  assert.deepEqual(defaultFieldMarkCommands.map(c => [c.label,c.template]),
    [['速至','快到这里'],['别来','这里不用买了'],['注意','注意这里'],['有变','这个{q}改一下']]);
  assert.deepEqual(expandFieldMarkCommand('这个{q}改一下'), { text:'这个改一下', caret:2 });
  assert.deepEqual(expandFieldMarkCommand('🛒{q} A{q}'), { text:'🛒 A', caret:2 });
  assert.deepEqual(expandFieldMarkCommand('📍看到我'), { text:'📍看到我', caret:5 });
  assert.deepEqual(expandFieldMarkCommand('{q}这里'), { text:'这里', caret:0 });
});

test('missing sets use defaults, while an explicitly empty shared list stays empty', () => {
  const item = { id:'default-come',label:'私人速至',template:'请来这边' };
  const initial = parseFieldMarkCommandSnapshot({ shared:null,personal:{ revision:'1',items:[item] },canManage:false });
  const available = availableFieldMarkCommands(initial);
  assert.equal(available.length,5);
  assert.equal(new Set(available.map(c=>c.id)).size,5);
  assert.equal(available[4].label,item.label);
  assert.deepEqual(parseFieldMarkCommandSnapshot({ shared:{ revision:'1',items:[] },personal:null,canManage:true }).shared.items,[]);
  for (const invalid of [null,{}, {canManage:true}, { shared:{},personal:null,canManage:false }]) {
    assert.throws(()=>parseFieldMarkCommandSnapshot(invalid));
  }
  assert.throws(()=>validateFieldMarkCommands([item,item]));
  assert.throws(()=>validateFieldMarkCommands([{ ...item,label:'　' }]));
  assert.throws(()=>validateFieldMarkCommands([{ ...item,template:' ' }]));
});
