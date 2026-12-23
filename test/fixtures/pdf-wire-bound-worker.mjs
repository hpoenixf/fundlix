// Advertise one byte over the uploaded-PDF receipt limit. No body is sent
// or allocated: the host must reject the header, not wait for the deadline.
process.stdin.resume();
process.stdin.once('end', () => {
  const header = Buffer.alloc(4);
  header.writeUInt32BE(6 * 131072 + 131072 + 4096 + 1);
  process.stdout.write(header);
  setInterval(() => {}, 1000);
});
