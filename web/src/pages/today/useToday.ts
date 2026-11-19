import { useEffect, useState } from 'preact/hooks';
import type { StateResponse } from '../../../../src/api/contract';
import type { ApiClient } from '../../api/client';

export type TodayViewModel =
  | { status: 'loading' }
  | { status: 'ready'; state: StateResponse }
  | { status: 'unreachable' };

export function useToday(api: ApiClient): TodayViewModel {
  const [viewModel, setViewModel] = useState<TodayViewModel>({
    status: 'loading',
  });

  // The API client is fixed for the page's lifetime, so the state is fetched
  // once on mount, not again whenever the caller passes a new client object.
  useEffect(() => {
    let unmounted = false;
    api.getState().then(
      (state) => {
        if (!unmounted) setViewModel({ status: 'ready', state });
      },
      () => {
        if (!unmounted) setViewModel({ status: 'unreachable' });
      },
    );
    return () => {
      unmounted = true;
    };
  }, []);

  return viewModel;
}
