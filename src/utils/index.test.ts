import { getEventListeners } from 'node:events';

import { sleep } from './index.js';

describe(sleep.name, () => {
  it('resolves after the given time', async () => {
    const start = performance.now();

    await sleep(50, new AbortController().signal);

    expect(performance.now() - start).toBeGreaterThanOrEqual(45);
  });

  it('resolves early when the signal is aborted during the sleep', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('Cancelled')), 10);
    const start = performance.now();

    await sleep(1000, controller.signal);

    expect(performance.now() - start).toBeLessThan(100);
  });

  it('resolves immediately when the signal is already aborted', async () => {
    const start = performance.now();

    await sleep(1000, AbortSignal.abort(new Error('Cancelled')));

    expect(performance.now() - start).toBeLessThan(100);
  });

  it('removes its listener from the signal after finishing', async () => {
    const controller = new AbortController();

    await sleep(1, controller.signal);

    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });
});
