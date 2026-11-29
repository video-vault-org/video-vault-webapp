import { expect, test, vi } from 'vitest';
import { Buffer } from 'node:buffer';
import { encryptionPackets, pumpEncryption } from '../lib/encryptionPackets';
import { CHUNK, createKeys, decrypt, encryptedFileSize, layout } from '../lib/crypto';

test.each([0, 1, CHUNK, CHUNK + 1, CHUNK * 33 + 17])(
  'streams %i bytes in bounded transport packets without changing decryption or AAD',
  async (size) => {
    const keys = await createKeys();
    const original = new Uint8Array(size).fill(42);
    const packets = [];
    for await (const packet of encryptionPackets(new Blob([original]), 'video', 'v.video', keys.encryption, 8192)) {
      expect(packet.byteLength).toBeLessThanOrEqual(8192);
      packets.push(packet);
    }
    const encrypted = new Blob(packets);
    expect(encrypted.size).toBe(encryptedFileSize(size));
    expect(layout(encrypted.size).length).toBe(size);
    expect(Buffer.from(await (await decrypt(encrypted, 'video', 'v.video', keys)).arrayBuffer()).equals(Buffer.from(original))).toBe(true);
    await expect(decrypt(encrypted, 'thumbnail', 'v.video', keys)).rejects.toThrow();
  },
  15000
);

test('keeps one upload in flight and prepares at most one following packet until it is acknowledged', async () => {
  let produced = 0,
    active = 0,
    maximum = 0;
  const acknowledgements: (() => void)[] = [];

  const packets = async function* () {
    for (let i = 0; i < 4; i++) {
      produced++;
      yield new Uint8Array([i]);
    }
  };

  const running = pumpEncryption(
    packets(),
    async (packet, offset) => {
      expect(packet[0]).toBe(offset);
    structuredClone(packet.buffer, { transfer: [packet.buffer] });
      maximum = Math.max(maximum, ++active);
      await new Promise<void>((resolve) => acknowledgements.push(resolve));
      active--;
    },
    () => {}
  );
  for (let index = 0; index < 4; index++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(produced).toBe(Math.min(index + 2, 4));
    expect(acknowledgements).toHaveLength(index + 1);
    acknowledgements[index]();
  }
  await running;
  expect(maximum).toBe(1);
});

test('rejects invalid packet sizes and computes multi-GiB lengths without allocating the file', async () => {
  expect(encryptedFileSize(3 * 1024 ** 3)).toBeGreaterThan(3 * 1024 ** 3);
  expect(() => encryptedFileSize(-1)).toThrow();
  const keys = await createKeys();
  for (const size of [0, 4 * 1024 ** 2 + 1]) {
    const iterator = encryptionPackets(new Blob(), 'video', 'v.video', keys.encryption, size);
    await expect(iterator.next()).rejects.toThrow('Invalid packet size');
  }
});

test('preserves file read failures before another packet can be produced', async () => {
  const keys = await createKeys();
  const cause = new DOMException('File is no longer readable', 'NotReadableError');
  const file = new Blob(['video']);
  const original = file.slice.bind(file);
  file.slice = (...args) => {
    const part = original(...args);
    part.arrayBuffer = async () => { throw cause; };
    return part;
  };
  const packets = encryptionPackets(file, 'video', 'v.video', keys.encryption, 8192);
  await expect(packets.next()).rejects.toMatchObject({ phase: 'file-read', cause });
});


test('distinguishes Web Crypto failures from source-file read errors and preserves their cause', async () => {
  const keys = await createKeys();
  const cause = new DOMException('Encryption failed', 'OperationError');
  vi.spyOn(crypto.subtle, 'encrypt').mockRejectedValueOnce(cause);
  const packets = encryptionPackets(new Blob(['video']), 'video', 'v.video', keys.encryption, 8192);
  await expect(packets.next()).rejects.toMatchObject({ phase: 'encryption', cause });
});

test('approximately 4 MiB packets preserve complete encrypted chunk boundaries after the wrapped key', async () => {
  const keys = await createKeys();
  const stride = CHUNK + 28;
  const limit = 120 * stride;
  const original = new Uint8Array(CHUNK * 242 + 7).fill(42);
  const packets: Uint8Array<ArrayBuffer>[] = [];
  for await (const packet of encryptionPackets(new Blob([original]), 'video', 'v.video', keys.encryption, limit)) packets.push(packet);
  expect(packets[0].byteLength).toBe(40 + 119 * stride);
  expect(packets[1].byteLength).toBe(120 * stride);
  expect(packets.every((packet) => packet.length <= limit)).toBe(true);
  expect((packets[0].length - 40) % stride).toBe(0);
  const restored = await decrypt(new Blob(packets), 'video', 'v.video', keys);
  expect(Buffer.from(await restored.arrayBuffer()).equals(Buffer.from(original))).toBe(true);
}, 15000);
