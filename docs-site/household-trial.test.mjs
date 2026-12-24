import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateHouseholdTrial } from './public/local-address.js';
import { cashfloor } from '../src/finance/cashfloor.mts';

const base = { savings: '2000', months: '3', expense: '4000', reserve: '20000' };
const run = change => calculateHouseholdTrial({ ...base, ...change });

test('separate missed deposits from living expenses; neither is deducted twice', () => {
  assert.deepEqual(run({}), { missed:'6000.00',spent:'12000.00',remaining:'8000.00',unfunded:'0.00' });
  assert.equal(run({savings:'0'}).remaining, '8000.00');
  assert.equal(run({expense:'0'}).missed,'6000.00');
  assert.deepEqual(run({months:'0'}), {missed:'0.00',spent:'0.00',remaining:'20000.00',unfunded:'0.00'});
  assert.deepEqual(run({months:'6'}), {missed:'12000.00',spent:'24000.00',remaining:'0.00',unfunded:'4000.00'});
});

test('reuse cashfloor month-end amounts and shortages exactly, including fractional cents and large balances', () => {
  for (const [reserve, expense, savings] of [['0.01','0.02','1.99'],['20000','4000','2000'],['9999999999999999.99','0.01','9999999999999999.99']]) {
    const ledger = (openingLiquidCash, amount) => cashfloor({
      currency:'CNY', openingLiquidCash,floor:'0',events:[{id:'monthly',month:'monthly',amount,status:'assumed'}]
    });
    const cash = ledger(reserve, '-' + expense);
    const saved = ledger('0', savings);
    for (let months = 1; months <= cash.horizonMonths; months++) {
      const actual = run({reserve,expense,savings,months:String(months)});
      const row = cash.months[months-1];
      assert.equal(actual.missed, saved.months[months-1].beforeAdditional);
      assert.equal(actual.remaining,row.beforeAdditional.startsWith('-')?'0.00':row.beforeAdditional);
      assert.equal(actual.unfunded,row.baselineShortfall);
    }
  }
  assert.deepEqual(run({savings:'9999999999999999.99',expense:'0.01',reserve:'0.03',months:'3'}),
    {missed:'29999999999999999.97',spent:'0.03',remaining:'0.00',unfunded:'0.00'});
});

test('blank, negative, invalid fractional and out-of-window input fails rather than assuming zero', () => {
  for (const key of ['savings','expense','reserve']) {
    for (const value of ['', '-1', '1.001','1e5','NaN','10000000000000000', null, 0])
      assert.throws(() => run({[key]:value}), key + ': ' + value);
  }
  for (const months of ['', '-1', '13', '1.5', '1e1','01',null,0]) assert.throws(() => run({months}), String(months));
});
