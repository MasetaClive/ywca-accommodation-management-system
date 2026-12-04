import {test} from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import os from 'node:os';
import {assertIsolated,LIVE_DB_PATH} from '../backend/tests/helpers/db-isolation.mjs';
test('E2E database guard fails closed for operational, legacy, missing and escaped paths',()=>{
 for(const value of [undefined,'',LIVE_DB_PATH,'C:\\YWCA-Secure\\Local-Environment\\installed-20261105-121532\\accommodation.db','\\\\server\\share\\db.sqlite',path.resolve(os.tmpdir(),'..','outside-test.db')])assert.throws(()=>assertIsolated({ACCOMMO_DB_PATH:value}));
 const permitted=path.join(os.tmpdir(),'accommo-test-browser-guard','test.db');assert.equal(assertIsolated({ACCOMMO_DB_PATH:permitted}),path.resolve(permitted));
});
