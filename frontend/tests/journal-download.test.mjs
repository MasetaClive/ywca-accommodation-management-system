import { test } from 'node:test';
import assert from 'node:assert/strict';
import { downloadJournal } from '../src/journalDownload.js';
test('manager download uses authenticated API helper and only saves the returned file',async()=>{
  const calls=[],saved=[],file={filename:'NOT-FOR-PASTEL-IMPORT-shift-4-YWCA-SHIFT-4.csv',content:'INTERNAL REVIEW',mediaType:'text/csv'};
  const request=async url=>{calls.push(url);return file;};
  await downloadJournal(request,4,'internal',value=>saved.push(value));
  assert.deepEqual(calls,['/end-of-shift/journals/4/download?format=internal']);assert.deepEqual(saved,[file]);
});
test('authorization errors never create a downloadable file',async()=>{
  let saves=0;
  await assert.rejects(downloadJournal(async()=>{throw new Error('Not authorized (HTTP 403)');},4,'internal',()=>saves++),/403/);
  assert.equal(saves,0);
});
