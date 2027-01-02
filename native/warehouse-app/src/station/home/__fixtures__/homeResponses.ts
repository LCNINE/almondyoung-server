/** 홈 현황이 부르는 조회마다 정상 응답 하나 */
const now = new Date().toISOString();
export const HOME_RESPONSES: Array<[RegExp, unknown]> = [
  [
    /^\/outbound-batches\/v2\?/,
    [
      {
        id: 'b1',
        batchNumber: 'OB-1001',
        name: '',
        status: 'picking',
        totalItems: 4,
        totalQty: 4,
        startedAt: now,
        withdrawingItems: 0,
        createdAt: now,
      },
      {
        id: 'b2',
        batchNumber: 'OB-1002',
        name: '',
        status: 'canceled',
        totalItems: 1,
        totalQty: 1,
        startedAt: null,
        withdrawingItems: 0,
        createdAt: now,
      },
    ],
  ],
  [
    /^\/outbound-batches\/b1\/work-items$/,
    [
      { id: '1', shipmentId: 's1', status: 'completed' },
      { id: '2', shipmentId: 's2', status: 'queued' },
      { id: '3', shipmentId: 's3', status: 'queued' },
      { id: '4', shipmentId: 's4', status: 'completed' },
    ],
  ],
  [
    /^\/outbound-batches\/b1\/waybill-label-states$/,
    [{ shipmentId: 's2', cancelPending: true }],
  ],
  [
    /^\/outbound-refills\/pending/,
    [{ shipmentId: 's3', trackingNo: null, recipientMasked: '', items: [] }],
  ],
  [
    /^\/inventory\/expected-arrivals/,
    {
      warehouseId: 'w',
      totalDocuments: 1,
      totalOutstandingQuantity: 7,
      arrivals: [
        {
          source: 'purchase_order',
          documentId: 'po-9',
          type: 'domestic',
          supplier: { id: 'v', name: '미곤상사' },
          expectedDate: '2026-12-15',
          totalOutstandingQuantity: 7,
          lines: [],
        },
      ],
    },
  ],
  [
    /^\/inbound\/putaway\/pending/,
    {
      total: 2,
      truncated: false,
      items: [
        {
          lineId: 'l1',
          skuId: 'k1',
          skuName: '퍼마블렌드 브라운',
          skuCode: 'PB',
          pendingQty: 3,
          usualLocationCode: 'A-01-02',
          receivedAt: now,
        },
        {
          lineId: 'l2',
          skuId: 'k1',
          skuName: '퍼마블렌드 브라운',
          skuCode: 'PB',
          pendingQty: 2,
          usualLocationCode: null,
          receivedAt: now,
        },
      ],
    },
  ],
  [/^\/inbound\/putaway\/today/, { items: [] }],
  [/^\/inbound\/receipts\?/, { total: 5, serverTime: now, items: [] }],
  [
    /^\/admin\/customer-return-receiving/,
    { total: 2, items: [{ stage: 'awaiting' }, { stage: 'ready' }] },
  ],
  [
    /^\/return-bins\/mine/,
    { id: null, barcode: 'RB', warehouseId: 'w', items: [{ skuId: 'k' }] },
  ],
];
