import type { Metadata } from 'next';
import RouteGuard from '@/components/layout/route-guard';
import { StockEventEdits } from '@/features/inventory/status/components/event-edits';
import {
  EDIT_LIST_NAMES,
  type EditKind,
} from '@/features/inventory/status/components/event-edits/open-window';

export const dynamic = 'force-dynamic';

type Props = { searchParams: Promise<{ kind?: string | string[] }> };

const kindOf = async (
  searchParams: Props['searchParams']
): Promise<EditKind> =>
  (await searchParams).kind === 'delete' ? 'delete' : 'edit';

export async function generateMetadata({
  searchParams,
}: Props): Promise<Metadata> {
  return { title: EDIT_LIST_NAMES[await kindOf(searchParams)] };
}

export default async function StockEventEditsWindowPage({
  searchParams,
}: Props) {
  const kind = await kindOf(searchParams);

  return (
    <RouteGuard screen="/stock-event-edits-window">
      <StockEventEdits key={kind} kind={kind} />
    </RouteGuard>
  );
}
