import { pathToFileURL } from 'node:url';
import { UPLOADED_PDF_LIMITS, LINKED_PDF_LIMITS } from './parse-limits.mts';

// One ready and one terminal JSON frame. Check the header before allocating or
// decoding a body; a partial header/body is never a successful receipt.
export function readPdfFrames(maxBytes: number, receive: (value: unknown) => void) {
  const header = Buffer.alloc(4);
  let used = 0,
    frames = 0,
    body: Buffer | undefined;
  return (chunk: Buffer) => {
    for (let offset = 0; offset < chunk.length;) {
      const target = body ?? header;
      const take = Math.min(chunk.length - offset, target.length - used);
      chunk.copy(target, used, offset, offset + take);
      offset += take;
      used += take;
      if (used !== target.length) continue;
      used = 0;
      if (!body) {
        const length = header.readUInt32BE();
        if (++frames > 2 || length === 0 || length > maxBytes) throw new Error('PDF_WIRE_LIMIT');
        body = Buffer.allocUnsafe(length);
      } else {
        const bytes = body;
        body = undefined;
        receive(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      }
    }
  };
}

// Compatibility adapter inside the owned child only. The extraction worker is
// still the same byte-for-byte file whose hash is frozen in existing snapshots.
// The parent opens ordinary pipes, never a Node IPC deserialization channel.
if (import.meta.main) {
  const [workerPath, profile] = process.argv.slice(2);
  if (
    !workerPath ||
    (profile && profile !== 'linked-web-pdf@1' && profile !== 'linked-web-pdf-bounded@1')
  )
    throw new Error('PDF_WORKER_INPUT');
  Object.defineProperty(process, 'send', {
    value: (message: unknown) => {
      const body = Buffer.from(JSON.stringify(message));
      const header = Buffer.allocUnsafe(4);
      header.writeUInt32BE(body.length);
      process.stdout.write(header);
      return process.stdout.write(body);
    }
  });
  await import(pathToFileURL(workerPath).href);
  const limit = (profile ? LINKED_PDF_LIMITS : UPLOADED_PDF_LIMITS).bytes;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const part of process.stdin) {
    const bytes = Buffer.from(part);
    total += bytes.length;
    if (total > limit) throw new Error('PDF_WORKER_INPUT');
    chunks.push(bytes);
  }
  process.emit(
    'message',
    { bytes: Buffer.concat(chunks, total), ...(profile ? { profile } : {}) },
    undefined
  );
}
