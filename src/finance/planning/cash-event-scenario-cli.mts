import { readFileSync } from 'node:fs';
import { compareCashEventScenario } from './cash-event-scenario.mts';

const help = 'Usage: node src/finance/planning/cash-event-scenario-cli.mts --input FILE|-';
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(help);
} else {
  try {
    if (args.length !== 2 || args[0] !== '--input') throw Error(help);
    const bytes = readFileSync(args[1] === '-' ? 0 : args[1]);
    if (bytes.length > 8 * 1024 * 1024) throw Error('CASH_SCENARIO_LIMIT');
    const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    console.log(JSON.stringify(compareCashEventScenario(input), null, 2));
  } catch (error) {
    console.error(
      error instanceof Error && /^CASH_[A-Z_]+$/.test(error.message)
        ? error.message
        : 'CASH_SCENARIO_INVALID_INPUT'
    );
    process.exitCode = 1;
  }
}
