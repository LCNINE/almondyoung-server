import type { AffectedLine } from '@packages/domain-types';
import type { OrderCollectionFailureDto } from '@/lib/api/domains/channel/order-collection-failures.client';

export const QUARANTINE_REASONS = [
  'channel_product_identification_failed',
  'order_collection_processing_failed',
  'collected_order_modification_not_accepted',
] as const;

export type QuarantineView = 'all' | 'need' | 'cs';

export type QuarantineSearch = {
  channel?: string;
  reason?: string;
  createdFrom?: string;
  createdTo?: string;
  externalOrderId?: string;
};

const VIEW_REASONS: Record<QuarantineView, readonly string[]> = {
  all: QUARANTINE_REASONS,
  need: [
    'channel_product_identification_failed',
    'order_collection_processing_failed',
  ],
  cs: ['collected_order_modification_not_accepted'],
};

export function effectiveReasons(
  view: QuarantineView,
  reason?: string
): string[] {
  return VIEW_REASONS[view].filter((value) => !reason || value === reason);
}

export type QuarantineLineRow = {
  failure: OrderCollectionFailureDto;
  line: AffectedLine | null;
  /** 주문 칸이 차지할 줄 수. 같은 주문의 두 번째 줄부터는 0 */
  span: number;
  collectedOn: string;
};

const KST_DATE = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' });

export function toLineRows(
  failures: OrderCollectionFailureDto[]
): QuarantineLineRow[] {
  return failures.flatMap((failure) => {
    const lines = failure.affectedLines?.length
      ? failure.affectedLines
      : [null];
    const collectedOn = KST_DATE.format(new Date(failure.createdAt));

    return lines.map((line, index) => ({
      failure,
      line,
      span: index === 0 ? lines.length : 0,
      collectedOn,
    }));
  });
}
