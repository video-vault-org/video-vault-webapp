// Transport groups whole authenticated chunks; the encryption format itself stays unchanged.
const TRANSFER_CHUNKS = Math.floor((4 * 1024 ** 2) / (34 * 1024 + 28));
const TRANSFER_PLAINTEXT_BYTES = TRANSFER_CHUNKS * 34 * 1024;

const transferEnd = function (from: number, end: number): number {
  return Math.min(end, (Math.floor(from / (34 * 1024)) + TRANSFER_CHUNKS) * (34 * 1024) - 1);
};

export { TRANSFER_CHUNKS, TRANSFER_PLAINTEXT_BYTES, transferEnd };
