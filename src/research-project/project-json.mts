import type { Fields } from './contracts.mts';
import { open, constants } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { safeDirectory } from '../storage/files.mts';

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
// Call only on syntactically valid JSON. Scan its original string tokens
// (not the already-parsed object's keys) and compare decoded member names
// within each object, including escaped spellings. Keep other project reads
// unchanged unless the caller explicitly needs an unambiguous wire record.
function rejectDuplicateMembers(text: string) {
  const levels: (Set<string> | null)[] = [];
  for (let at = 0; at < text.length; at++) {
    const token = text[at];
    if (token === '{') levels.push(new Set());
    else if (token === '[') levels.push(null);
    else if (token === '}' || token === ']') levels.pop();
    else if (token === '"') {
      const start = at++;
      while (at < text.length) {
        if (text[at] === '\\') at += 2;
        else if (text[at] === '"') break;
        else at++;
      }
      let next = at + 1;
      while (next < text.length && /[ \t\r\n]/u.test(text[next])) next++;
      if (text[next] !== ':') continue;
      const members = levels.at(-1);
      const name: string = JSON.parse(text.slice(start, at + 1));
      if (!members || members.has(name)) fail('PROJECT_JSON_DUPLICATE_KEY');
      members.add(name);
    }
  }
}
export async function readProjectJson<T = Fields>(
  path: string,
  limit = 2097152,
  { rejectDuplicateKeys = false } = {}
): Promise<T> {
  await safeDirectory(dirname(resolve(path)));
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) fail('PROJECT_UNSAFE_FILE');
    const buffer = Buffer.alloc(limit + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    const bytes = buffer.subarray(0, size);
    if (bytes.length > limit) fail('PROJECT_UNSAFE_FILE');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const parsed: T = JSON.parse(text);
    if (rejectDuplicateKeys) rejectDuplicateMembers(text);
    return parsed;
  } finally {
    await file.close();
  }
}
