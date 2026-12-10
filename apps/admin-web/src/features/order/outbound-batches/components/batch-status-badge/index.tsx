import { cn } from '@/lib/utils';
import type { OutboundBatchStatus } from '@/lib/types/dto/fulfillment';
import { BATCH_STATUS_LABELS } from '../../batch-list-model';

const STATUS_TONES: Record<OutboundBatchStatus, string> = {
  created: 'font-semibold text-gray-500',
  picking: 'font-bold text-gray-900',
  completed: 'text-gray-500',
  canceled: 'text-gray-400 line-through',
};

export function BatchStatusBadge({ status }: { status: OutboundBatchStatus }) {
  return (
    <span className={cn('text-[13px]', STATUS_TONES[status])}>
      {BATCH_STATUS_LABELS[status] ?? status}
    </span>
  );
}
