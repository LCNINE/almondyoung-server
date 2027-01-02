"use server"

import { api } from "../api"
import { ApiAuthError, HttpApiError } from "../api-error"

export type SubmitReportResult =
  | { ok: true }
  | {
      ok: false
      reason: "invalid" | "rate_limited" | "unavailable"
      message?: string
    }

const TEXT_FIELDS = ["name", "phoneNumber", "damageDescription", "consent"] as const

/**
 * 개인정보 유출 피해제보 접수. 로그인 없이도 받는다 — 로그인했으면 토큰을 함께 보내 누구인지 남긴다.
 * 실패를 던지지 않고 결과로 돌려준다(폼이 입력값을 지우지 않고 이유를 보여 준다).
 */
export async function submitPrivacyIncidentReport(
  formData: FormData
): Promise<SubmitReportResult> {
  // Server Action 이 받은 FormData 를 그대로 넘기면 글자 칸이 빠지는 일이 있어 새로 구성한다(lib/api/file/upload.ts).
  const buildBody = () => {
    const forward = new FormData()
    for (const field of TEXT_FIELDS) {
      const value = formData.get(field)
      if (typeof value === "string") forward.append(field, value)
    }
    for (const image of formData.getAll("images")) {
      if (image instanceof File) forward.append("images", image, image.name)
    }
    return forward
  }
  const send = (withAuth: boolean) =>
    api("ugc", "/privacy-incident-reports", {
      method: "POST",
      body: buildBody(),
      withAuth,
      timeout: 20000,
    })

  try {
    try {
      await send(true)
    } catch (error) {
      // 로그인하지 않았으면 api() 가 보내기 전에 막는다 — 그때는 토큰 없이 보낸다.
      if (!(error instanceof ApiAuthError)) throw error
      await send(false)
    }
    return { ok: true }
  } catch (error) {
    if (error instanceof HttpApiError && error.status === 400) {
      return { ok: false, reason: "invalid", message: error.message }
    }
    if (error instanceof HttpApiError && error.status === 429) {
      return { ok: false, reason: "rate_limited" }
    }
    return { ok: false, reason: "unavailable" }
  }
}
