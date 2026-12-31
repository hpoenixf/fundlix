import { readFileSync } from 'node:fs';
import { parseIntegerJson } from '../core/json-integer.mts';
import { compareCommutes } from './commute-choices.mts';

const args = process.argv.slice(2);
try {
  if (args.length !== 2 || args[0] !== '--input') throw new Error('Expected --input FILE');
  const input = parseIntegerJson(readFileSync(args[1], 'utf8'));
  console.log(JSON.stringify(compareCommutes(input), null, 2));
} catch {
  console.error(
    'Expected a valid monthly commute scenario. Usage: commute-choices-cli.mts --input FILE'
  );
  process.exitCode = 1;
}
