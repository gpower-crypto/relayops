import test from 'node:test';
import assert from 'node:assert/strict';
import { decimalId, parseProviderJson, signWebhook, verifyWebhook, encodeCursor, cursorUsable } from '../../packages/contracts/src/primitives.ts';

test('provider numeric identifiers survive JSON without rounding', () => {
  assert.deepEqual(parseProviderJson('{"id":9007199254740993,"workflow_id":123,"run_number":1842}'), {id:'9007199254740993',workflow_id:'123',run_number:1842});
  assert.equal(decimalId('9223372036854775807'),'9223372036854775807');
  for (const value of ['9223372036854775808','0','01','1e3',9007199254740992,{},null]) assert.throws(()=>decimalId(value));
});
test('signature covers exact bytes and rejects invalid digest', () => {
  const raw = Buffer.from('{"message":"é"}\n'); const secret = 'fixture-only';
  const sig = signWebhook(raw,secret);
  assert.equal(verifyWebhook(raw,secret,sig),true);
  assert.equal(verifyWebhook(Buffer.from('{"message":"é"}'),secret,sig),false);
  for (const value of [undefined,'sha1=abc','sha256=abc',sig.toUpperCase(),[sig]]) assert.equal(verifyWebhook(raw,secret,value),false);
  assert.equal(verifyWebhook(raw,'',sig),false);
});
test('cursor is scoped and cannot be future or behind retention floor', () => {
  const scope = {installationId:'101',repoId:'501',epoch:'1'};
  const cursor = (seq:string)=>encodeCursor({...scope,seq});
  assert.equal(cursorUsable(cursor('90'),scope,'100','91'),true);
  assert.equal(cursorUsable(cursor('89'),scope,'100','91'),false);
  assert.equal(cursorUsable(cursor('101'),scope,'100','91'),false);
  assert.equal(cursorUsable(cursor('100'),{...scope,repoId:'502'},'100','91'),false);
  assert.equal(cursorUsable(cursor('100'),{...scope,epoch:'2'},'100','91'),false);
  assert.equal(cursorUsable('v1.101.501.1.-1',scope,'100','91'),false);
});
