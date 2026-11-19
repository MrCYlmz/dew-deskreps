import type { StateResponse } from '../../../src/api/contract';

export interface ApiClient {
  getState(): Promise<StateResponse>;
}

export function createApiClient(): ApiClient {
  return {
    async getState() {
      const response = await fetch('/api/state');
      if (!response.ok) {
        throw new Error(
          `GET /api/state failed with status ${String(response.status)}`,
        );
      }
      return (await response.json()) as StateResponse;
    },
  };
}
