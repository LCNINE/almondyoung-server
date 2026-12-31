/** core `RefundWaitDto` */
export interface RefundWait {
  salesOrderId: string;
  requestedAt: string;
  refundState: 'pending' | 'failed' | 'not_sent' | 'unknown' | 'completed';
  /** null 이면 아직 기다리는 중 */
  outcome: 'cancelled' | 'shipped' | 'released' | 'not_sent' | null;
  held: boolean;
  runningBatches: { id: string; batchNumber: string }[];
  shipsElsewhere: boolean;
  lastError: string | null;
}
