import { base64, canonical, utf8 } from './crypto';
import type { Keys } from './types';

const blockSize = 4 * 1024 ** 2;

/** Hash the same plaintext blocks regardless of encryption or transport boundaries. */
const fileFingerprint = function (keys: Keys) {
  const block = new Uint8Array(blockSize);
  const hashes: string[] = [];
  let size = 0;
  let used = 0;

  const flush = async function () {
    hashes.push(base64(new Uint8Array(await crypto.subtle.digest('SHA-256', block.subarray(0, used)))));
    used = 0;
  };

  return {
    async add(data: Uint8Array) {
      size += data.length;
      for (let offset = 0; offset < data.length; ) {
        const length = Math.min(blockSize - used, data.length - offset);
        block.set(data.subarray(offset, offset + length), used);
        offset += length;
        used += length;
        if (used === blockSize) await flush();
      }
    },

    async finish() {
      if (used) await flush();
      return base64(
        new Uint8Array(await crypto.subtle.sign('HMAC', keys.auth, utf8(canonical(['file-v1', size, hashes]))))
      );
    }
  };
};

export { fileFingerprint, blockSize };
