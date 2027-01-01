import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

function statementDates(postedOn: unknown, rule?: { statement?: string; dueAfterDays?: number }) {
  if (typeof postedOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(postedOn)) {
    throw new Error('Expected postedOn in YYYY-MM-DD format');
  }
  const date = new Date(postedOn);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== postedOn) {
    throw new Error('Invalid posting date');
  }
  if (rule?.statement == null || rule.dueAfterDays == null) {
    return { status: 'unknown', statementDate: null, dueDate: null };
  }
  if (rule.statement !== 'month-end') throw new Error('Only month-end statements are supported');
  if (!Number.isSafeInteger(rule.dueAfterDays) || rule.dueAfterDays < 0) {
    throw new Error('Expected a nonnegative whole number of calendar days');
  }

  // Day zero of the next month is the inclusive closing date for this month.
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  const statementDate = date.toISOString().slice(0, 10);
  date.setUTCDate(date.getUTCDate() + rule.dueAfterDays);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() > 9999) {
    throw new Error('Due date outside YYYY-MM-DD range');
  }
  return { status: 'known', statementDate, dueDate: date.toISOString().slice(0, 10) };
}

try {
  const { values } = parseArgs({ options: { input: { type: 'string' } } });
  if (!values.input) throw new Error('Expected --input FILE|-');
  const input = JSON.parse(readFileSync(values.input === '-' ? 0 : values.input, 'utf8'));
  console.log(JSON.stringify(statementDates(input?.postedOn, input?.rule)));
} catch (error) {
  console.error(error instanceof SyntaxError ? 'Invalid JSON' : (error as Error).message);
  process.exitCode = 1;
}
