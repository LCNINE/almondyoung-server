import type {
  PrintFileRejectionDto,
  PrintProgressDto,
} from "../dto/print-orders"

// 와우프레스가 돌려보내 고객이 다시 올려야 하는 인쇄 파일 줄
export interface PrintFileRejection extends PrintFileRejectionDto {}

// 주문 상세 인쇄 줄의 진행 단계와 출고 뒤 송장
export interface PrintProgress extends PrintProgressDto {}
