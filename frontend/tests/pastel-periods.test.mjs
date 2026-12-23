import {test} from 'node:test';import assert from 'node:assert/strict';import {periodDates} from '../src/pastelPeriods.js';
test('Pastel UI day range',()=>assert.deepEqual(periodDates('day','2026-12-23'),{from:'2026-12-23',to:'2026-12-23'}));
test('Pastel UI Monday to Sunday week and cross-year selection',()=>assert.deepEqual(periodDates('week','2027-01-01'),{from:'2026-12-28',to:'2027-01-03'}));
test('Pastel UI month includes leap day',()=>assert.deepEqual(periodDates('month','2024-02-10'),{from:'2024-02-01',to:'2024-02-29'}));
test('Pastel UI year supports historical selection',()=>assert.deepEqual(periodDates('year','2020-06-14'),{from:'2020-01-01',to:'2020-12-31'}));
test('Pastel UI custom inclusive dates',()=>assert.deepEqual(periodDates('custom','', '2026-12-01','2026-12-23'),{from:'2026-12-01',to:'2026-12-23'}));
test('Pastel UI invalid, missing, impossible and reversed dates fail',()=>{for(const args of [['day','bad'],['month','2026-02-30'],['week',''],['year','0001-01-01'],['custom','', '2026-12-02','2026-12-01'],['bad','2026-12-23']])assert.equal(periodDates(...args),null);});
test('Pastel UI calendar ranges do not depend on local UTC offset or time',()=>assert.deepEqual(periodDates('month','2026-12-31'),{from:'2026-12-01',to:'2026-12-31'}));
