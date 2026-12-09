import { CsSearchStateProvider } from '@/features/cs/order-lookup/search-state';
import type { ReactNode } from 'react';

export default function CsLayout({ children }: { children: ReactNode }) {
  return <CsSearchStateProvider>{children}</CsSearchStateProvider>;
}
