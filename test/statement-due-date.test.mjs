import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const fixture = 'fixtures/finance/statement-due-date.json';
const example = JSON.parse(readFileSync(fixture, 'utf8'));

function run(data) {
  return spawnSync(
    process.execPath,
    ['src/finance/statement-due-date-cli.mts', '--input', data ? '-' : fixture],
    {
      input: JSON.stringify(data),
      encoding: 'utf8'
    }
  );
}

function result(data) {
  const response = run(data);
  assert.equal(response.status, 0, response.stderr);
  return JSON.parse(response.stdout);
}

test('a leap-day posting belongs to the February statement', () => {
  assert.deepEqual(result(), {
    status: 'known',
    statementDate: '2028-02-29',
    dueDate: '2028-03-20'
  });
});

test('the next day starts a new statement cycle', () => {
  assert.deepEqual(result({ ...example, postedOn: '2028-03-01' }), {
    status: 'known',
    statementDate: '2028-03-31',
    dueDate: '2028-04-20'
  });
});

test('uses the supplied calendar days across year end, including zero', () => {
  for (const [dueAfterDays, dueDate] of [
    [0, '2028-12-31'],
    [1, '2029-01-01']
  ]) {
    const rule = { statement: 'month-end', dueAfterDays };
    assert.equal(result({ postedOn: '2028-12-10', rule }).dueDate, dueDate);
  }
});

test('a missing or incomplete rule leaves both dates unknown', () => {
  for (const rule of [undefined, null, { statement: 'month-end' }, { dueAfterDays: 20 }]) {
    assert.deepEqual(result({ ...example, rule }), {
      status: 'unknown',
      statementDate: null,
      dueDate: null
    });
  }
});

test('rejects impossible dates and invalid rules without printing a result', () => {
  for (const data of [
    { ...example, postedOn: '2027-02-29' },
    { ...example, postedOn: '9999-12-31' },
    { ...example, rule: { ...example.rule, statement: 'weekly' } },
    { ...example, rule: { ...example.rule, dueAfterDays: -1 } },
    { ...example, rule: { ...example.rule, dueAfterDays: 1.5 } }
  ]) {
    const response = run(data);
    assert.equal(response.status, 1);
    assert.equal(response.stdout, '');
  }
});
