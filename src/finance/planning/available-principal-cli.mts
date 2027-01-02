import { readFileSync } from 'node:fs';
import { calculateAvailablePrincipal } from './available-principal.mts';

const help = 'Usage: node src/finance/planning/available-principal-cli.mts --input FILE|-';
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(help);
} else {
  try {
    if (args.length !== 2 || args[0] !== '--input') throw new Error('PRINCIPAL_USAGE');
    const bytes = readFileSync(args[1] === '-' ? 0 : args[1]);
    if (bytes.length > 8 * 1024 * 1024) throw new Error('PRINCIPAL_INPUT_TOO_LARGE');
    const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    console.log(JSON.stringify(calculateAvailablePrincipal(input), null, 2));
  } catch (error) {
    const message =
      error instanceof Error && /^PRINCIPAL_[A-Z_]+$/.test(error.message)
        ? error.message
        : 'PRINCIPAL_INVALID_INPUT';
    console.error(message);
    process.exitCode = 1;
  }
}
