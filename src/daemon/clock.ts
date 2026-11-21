import type { Clock } from '../domain/ports.js';

export const systemClock: Clock = {
  now: () => new Date(),
  every(intervalMs, run) {
    const timer = setInterval(() => {
      run().catch((error: unknown) => {
        console.error('A timed run failed', error);
      });
    }, intervalMs);
    return () => {
      clearInterval(timer);
    };
  },
};
