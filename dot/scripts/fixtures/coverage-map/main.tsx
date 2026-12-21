import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import NetworkCoverageOverview from '@/components/coverage/NetworkCoverageOverview';
import '@/index.css';

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient()}>
    <NetworkCoverageOverview subscriberMode={location.search === '?subscriber'} />
  </QueryClientProvider>,
);
