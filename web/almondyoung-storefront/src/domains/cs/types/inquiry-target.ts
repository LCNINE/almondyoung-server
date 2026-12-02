export interface InquiryOrderItem {
  id: string
  title: string
  variantTitle: string
  quantity: number
  thumbnail: string | null
  pimMasterId: string | null
}

export interface InquiryOrder {
  id: string
  displayId: number
  createdAt: string
  items: InquiryOrderItem[]
}

export interface InquiryProduct {
  pimMasterId: string
  title: string
  thumbnail: string | null
}

export type InquiryTarget =
  | { kind: "order"; order: InquiryOrder; lineItemIds: string[] }
  | { kind: "noOrder" }
  | { kind: "product"; product: InquiryProduct }
