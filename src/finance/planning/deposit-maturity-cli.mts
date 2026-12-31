import { readFileSync } from 'node:fs';
import { parseIntegerJson } from '../../core/json-integer.mts';
import { depositMaturity } from './deposit-maturity.mts';
const args = process.argv.slice(2);
try {
  if (args.length !== 1) throw Error();
  const source =
    args[0] === '--example'
      ? new URL('../../../fixtures/wealth-life/deposit-maturity.json', import.meta.url)
      : args[0] === '-'
        ? 0
        : args[0];
  console.log(
    JSON.stringify(depositMaturity(parseIntegerJson(readFileSync(source, 'utf8'))), null, 2)
  );
} catch {
  console.error(
    'Expected a CNY deposit-maturity@1 scenario with real dates, whole non-negative cents ' +
      'and unique IDs. Usage: deposit-maturity-cli.mts --example | FILE | -'
  );
  process.exitCode = 1;
}
