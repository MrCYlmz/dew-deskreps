import type { StateResponse } from '../../../src/api/contract';
import type { ApiClient } from '../../src/api/client';

export function apiClientReturning(state: StateResponse): ApiClient {
  return { getState: () => Promise.resolve(state) };
}

export function apiClientFailing(): ApiClient {
  return { getState: () => Promise.reject(new TypeError('Failed to fetch')) };
}
