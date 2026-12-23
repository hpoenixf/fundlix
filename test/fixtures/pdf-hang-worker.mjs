// Lifecycle fixture only; not a substitute for real PDF extraction.
import { writePdfFrame } from '../../src/pdf/parser-channel.mts';
process.stdin.resume();
process.stdin.once('end', () => {
  writePdfFrame({ kind: 'ready' });
  setInterval(() => {}, 1000);
});
