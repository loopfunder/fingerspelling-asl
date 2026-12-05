import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
test('PR checks have explicit read-only permissions and do not persist credentials',()=>{
 const files=fs.readdirSync('.github/workflows').filter(x=>/\.ya?ml$/.test(x));
 for(const file of files){const text=fs.readFileSync('.github/workflows/'+file,'utf8');
 if (!/\n\s+pull_request:/.test(text)) continue;
 assert.match(text,/permissions:(?:\s*\{\}|\s*\n\s+contents: read)/);
 if (/actions\/checkout@/.test(text)) assert.match(text,/persist-credentials: false/);
 assert.match(text,/timeout-minutes: [1-9][0-9]*/);
 assert.doesNotMatch(text,/pull_request_target|secrets\./);
 }
});
