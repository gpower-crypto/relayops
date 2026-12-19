import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixtureLog,fixtureManifest} from '../../packages/contracts/src/fixtures.ts';
import {sanitizeLog} from '../../packages/github/src/log-content.ts';
test('100k-line fixture has stable content, bounded retention and searchable late error',()=>{
  const raw=fixtureLog(),manifest=fixtureManifest(),retained=sanitizeLog(raw);
  assert.equal(manifest.lines,100000);assert.equal(raw.length,manifest.bytes);
  assert.equal(retained.lines.length,100000);assert.equal(retained.state,'truncated');
  assert.equal(retained.truncationReason,'line_length_cap');assert.match(retained.lines[73420],/ETIMEDOUT/);
  assert.equal(retained.lines.filter(l=>l.toLowerCase().includes('etimedout')).length,1);
  assert.ok(retained.lines[4].includes('<script>literal log text</script>'));assert.ok(!retained.lines[4].includes('\u001b'));
  assert.ok(Buffer.byteLength(retained.lines[9])<=16384);assert.equal(sanitizeLog(raw).revision,retained.revision);
  console.log(JSON.stringify({fixture:manifest,retainedLines:retained.lines.length,retainedBytes:retained.byteCount,revision:retained.revision}));
});
test('terminal controls, CRLF and truncation flags are handled without executing content',()=>{
  const x=sanitizeLog(Buffer.from('\u001b[31mRed\u001b[0m\r\n\u0000literal <b>text</b>\n'),true);
  assert.deepEqual(x.lines,['Red','literal <b>text</b>']);assert.equal(x.state,'truncated');assert.equal(x.truncationReason,'byte_cap');
});
