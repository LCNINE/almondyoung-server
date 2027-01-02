"use server"

import type { InteriorQuoteRequestDto } from "@/lib/types/dto/interior-quote"
import { api } from "../api"
import { HttpApiError } from "../api-error"

const CONTEXT_ID = "interior-quote-file"

type Rejected = { error: string }

// 서버액션 경계를 넘으면 에러 문구가 가려져서 고객이 고칠 수 있는 거절은 값으로 돌려준다
async function orRejected<T>(task: () => Promise<T>): Promise<T | Rejected> {
  try {
    return await task()
  } catch (error) {
    if (
      error instanceof HttpApiError &&
      [400, 409, 429].includes(error.status)
    ) {
      return { error: error.message }
    }

    throw error
  }
}

// 파일 본문은 서버액션을 지나지 않고 브라우저가 스토리지로 바로 올린다
export const presignInteriorQuoteFile = async (file: {
  fileName: string
  size: number
  mimeType: string
}) =>
  orRejected(() =>
    api<{ fileId: string; uploadUrl: string; headers: Record<string, string> }>(
      "fs",
      "/files/upload/presign",
      {
        method: "POST",
        body: { ...file, contextId: CONTEXT_ID, isPublic: false },
        withAuth: true,
      }
    )
  )

export const confirmInteriorQuoteFile = async (fileId: string) =>
  orRejected(async () => {
    await api("fs", "/files/upload/confirm", {
      method: "POST",
      body: { fileId },
      withAuth: true,
    })

    return { ok: true as const }
  })

export const submitInteriorQuote = async (body: InteriorQuoteRequestDto) =>
  orRejected(async () => {
    await api("pim", "/store/interior-quotes", {
      method: "POST",
      body,
      withAuth: true,
      timeout: 15_000,
    })

    return { ok: true as const }
  })
