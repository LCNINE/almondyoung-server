// core GET /store/print-orders/file-rejections
export interface PrintFileRejectionDto {
  salesOrderLineId: string
  channelOrderId: string
  channelOrderItemId: string | null
  productName: string
  rejectedAt: string
  jobstat: number | null
  acceptedExtensions: string[]
}

// core GET /store/print-orders/progress
export interface PrintProgressDto {
  salesOrderLineId: string
  channelOrderItemId: string | null
  status: "received" | "in_production" | "shipped" | "delivered"
  trackingNumber?: string
}
