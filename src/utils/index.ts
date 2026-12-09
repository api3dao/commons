import { ethers } from 'ethers';

// Resolves after the given time, or earlier when the signal is aborted.
export const sleep = async (ms: number, signal?: AbortSignal) => {
  if (signal?.aborted) return;

  await new Promise<void>((resolve) => {
    const stopSleeping = () => {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', stopSleeping);
      resolve();
    };

    const timeoutId = setTimeout(stopSleeping, ms);
    signal?.addEventListener('abort', stopSleeping, { once: true });
  });
};

export const generateRandomBytes32 = () => {
  return ethers.hexlify(ethers.randomBytes(32));
};
