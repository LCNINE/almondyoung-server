import type {
  PurchaseSatisfaction,
  PurchaseSatisfactionInput,
} from "@/lib/api/medusa/purchase-satisfaction"

export const MEMO_MAX = 300

export const REASON_SAVE_DELAY_MS = 800

export const REASON_CODES = [
  "ADDRESS_INPUT",
  "COUPON_DISCOUNT",
  "CASH_RECEIPT",
  "PAYMENT_METHOD",
  "PAYMENT_ERROR",
  "PRODUCT_SEARCH",
  "OTHER",
] as const

export type SatisfactionStep = "rate" | "detail" | "thanks"

export type SatisfactionState = {
  step: SatisfactionStep
  rating: number
  saving: boolean
  failed: boolean
  reasons: string[]
  memo: string
}

type Deps = {
  orderId: string
  initial: PurchaseSatisfaction | null
  save: (
    orderId: string,
    input: PurchaseSatisfactionInput
  ) => Promise<PurchaseSatisfaction>
  track: (name: string, params: Record<string, unknown>) => void
}

export function createSatisfactionFlow({ orderId, initial, save, track }: Deps) {
  let state: SatisfactionState = {
    step: initial ? "thanks" : "rate",
    rating: initial?.rating ?? 0,
    saving: false,
    failed: false,
    reasons: [],
    memo: "",
  }
  const listeners = new Set<() => void>()
  let reasonTimer: ReturnType<typeof setTimeout> | null = null
  let reasonEdits = 0
  let savedReasonEdits = 0
  let queue: Promise<unknown> = Promise.resolve()

  // 저장은 행 전체를 덮어쓰므로 한 줄로 세워 늦게 보낸 값이 먼저 도착하지 않게 한다
  const enqueue = (input: PurchaseSatisfactionInput) => {
    const run = queue.catch(() => undefined).then(() => save(orderId, input))
    queue = run

    return run
  }

  const detailInput = (): PurchaseSatisfactionInput => {
    const memo = state.memo.trim()

    return { rating: state.rating, reasons: state.reasons, ...(memo ? { memo } : {}) }
  }

  const cancelReasonSave = () => {
    if (reasonTimer) clearTimeout(reasonTimer)
    reasonTimer = null
  }

  const discardReasonSave = () => {
    cancelReasonSave()
    savedReasonEdits = reasonEdits
  }

  // 실패한 칩 저장은 다음 flush(다음에·페이지 숨김) 때 다시 보낸다
  const flushReasonSave = () => {
    cancelReasonSave()
    if (reasonEdits === savedReasonEdits) return
    const edits = reasonEdits
    enqueue(detailInput())
      .then(() => {
        savedReasonEdits = Math.max(savedReasonEdits, edits)
      })
      .catch(() => undefined)
  }

  const set = (patch: Partial<SatisfactionState>) => {
    state = { ...state, ...patch }
    listeners.forEach((l) => l())
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    canSubmit: () => state.reasons.length > 0 || state.memo.trim() !== "",

    async selectRating(rating: number) {
      if (state.saving) return
      discardReasonSave()
      set({ rating, saving: true, failed: false })
      try {
        await enqueue({ rating })
      } catch {
        set({ step: "rate", rating: 0, saving: false, failed: true })
        return
      }
      track("purchase_satisfaction", { rating })
      set({
        step: rating >= 4 ? "thanks" : "detail",
        saving: false,
        reasons: [],
        memo: "",
      })
    },

    toggleReason(code: string) {
      if (state.saving) return
      set({
        reasons: state.reasons.includes(code)
          ? state.reasons.filter((c) => c !== code)
          : [...state.reasons, code],
      })
      reasonEdits += 1
      cancelReasonSave()
      reasonTimer = setTimeout(flushReasonSave, REASON_SAVE_DELAY_MS)
    },

    flushReasonSave,

    setMemo(memo: string) {
      if (state.saving) return
      set({ memo: memo.slice(0, MEMO_MAX) })
    },

    async submitDetail() {
      if (state.saving || !this.canSubmit()) return
      cancelReasonSave()
      const edits = reasonEdits
      const reasons = state.reasons
      set({ saving: true, failed: false })
      try {
        await enqueue(detailInput())
      } catch {
        set({ saving: false, failed: true })
        return
      }
      savedReasonEdits = Math.max(savedReasonEdits, edits)
      track("purchase_satisfaction_detail", {
        reasons_count: reasons.length,
      })
      set({ step: "thanks", saving: false })
    },

    skip() {
      flushReasonSave()
      set({ step: "thanks", failed: false })
    },

    changeRating() {
      discardReasonSave()
      set({ step: "rate", failed: false, reasons: [], memo: "" })
    },
  }
}

export type SatisfactionFlow = ReturnType<typeof createSatisfactionFlow>
