import { expect, test } from 'vitest';
import { TRANSFER_CHUNKS, TRANSFER_PLAINTEXT_BYTES, transferEnd } from '../lib/transferSizing';

test('groups 120 complete crypto chunks below 4 MiB of ciphertext', () => {
  expect(TRANSFER_CHUNKS).toBe(120);
  expect(TRANSFER_PLAINTEXT_BYTES).toBe(120 * 34 * 1024);
  expect(TRANSFER_CHUNKS * (34 * 1024 + 28)).toBeLessThanOrEqual(4 * 1024 ** 2);
  expect(transferEnd(0, 10_000_000)).toBe(TRANSFER_PLAINTEXT_BYTES - 1);
  expect(transferEnd(17, 10_000_000)).toBe(TRANSFER_PLAINTEXT_BYTES - 1);
  expect(transferEnd(TRANSFER_PLAINTEXT_BYTES, 10_000_000)).toBe(2 * TRANSFER_PLAINTEXT_BYTES - 1);
  expect(transferEnd(0, 7)).toBe(7);
});
