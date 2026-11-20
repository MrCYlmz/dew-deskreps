import type { ApiClient } from './api/client';
import { TodayPage } from './pages/today/TodayPage';
import { useToday } from './pages/today/useToday';

interface AppProps {
  api: ApiClient;
}

export function App({ api }: AppProps) {
  return <TodayPage viewModel={useToday(api)} />;
}
