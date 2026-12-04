"use client"

import Link from "next/link"
import { useState, useTransition } from "react"

import { signInAction } from "@/app/actions"
import { PasswordInput } from "@/components/password-input"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  FloatingLabelInput,
  floatingInputClass,
} from "@/components/ui/floating-label-input"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

type Props = {
  redirectTo: string
  /**
   * 재인증 흐름에서 prefill 할 loginId. 있으면 readOnly 로 잠그고,
   * 없으면 빈 입력 필드로 둔다.
   */
  prefilledLoginId?: string
  /**
   * 재인증 흐름에서 매칭을 강제할 userId. server action 이 hidden 필드로 받아
   * promoteTokens 의 expectUserId 로 전달한다.
   */
  reauthUserId?: string
  hasAccounts?: boolean
  allowRecovery?: boolean
}

export function SignInForm({
  redirectTo,
  prefilledLoginId = "",
  reauthUserId = "",
  hasAccounts = false,
  allowRecovery = true,
}: Props) {
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [rejected, setRejected] = useState(false)
  const isReauth = reauthUserId.length > 0
  const qs = redirectTo
    ? `?${new URLSearchParams({ redirect_to: redirectTo }).toString()}`
    : ""
  const findAccountHref = `/find-account${qs}`
  // 재인증이고 loginId 를 이미 아는 경우 아이디 필드를 노출하지 않는다. hidden 으로만 제출해
  // 자동완성이 다른 계정 아이디로 덮어써 expectUserId 매칭이 깨지는 사고를 막는다.
  // (서버는 reauthUserId 로 엄격 매칭하므로 hidden 값 변조도 차단된다.)
  const hasPrefilledLoginId = isReauth && prefilledLoginId.length > 0

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    // 브라우저 말풍선 대신 아래 오류 줄에 사유를 보인다.
    const invalid = Array.from(e.currentTarget.elements).find(
      (el): el is HTMLInputElement =>
        el instanceof HTMLInputElement && !el.validity.valid
    )
    if (invalid) {
      setError(formatError(invalid))
      invalid.focus()

      return
    }

    const formData = new FormData(e.currentTarget)
    // 여기서 setError(null) 하지 않는다 — 결과가 오면 덮어쓴다. 미리 지우면 에러 줄이 사라지며
    // 버튼이 위로 튀었다가 다시 내려온다 (성공하면 어차피 화면을 떠난다).
    startTransition(async () => {
      const res = await signInAction(formData)
      if (res && !res.ok) {
        setError(res.error)
        setRejected(true)
      }
    })
  }

  return (
    <form noValidate onSubmit={onSubmit} className="flex flex-1 flex-col gap-4">
      <input type="hidden" name="redirectTo" value={redirectTo} />
      <input type="hidden" name="reauthUserId" value={reauthUserId} />
      {hasPrefilledLoginId ? (
        <input type="hidden" name="loginId" value={prefilledLoginId} />
      ) : (
        <FloatingLabelInput
          id="loginId"
          name="loginId"
          label="아이디"
          clearable
          autoComplete="username"
          required
          minLength={4}
          maxLength={20}
          pattern="[a-z0-9]+"
          defaultValue={prefilledLoginId}
        />
      )}
      <PasswordInput
        id="password"
        name="password"
        label="비밀번호"
        clearable
        placeholder=" "
        className={floatingInputClass}
        autoComplete="current-password"
        required
        minLength={8}
        maxLength={20}
        autoFocus={isReauth}
      />
      {!isReauth && (
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
          <Checkbox id="rememberMe" name="rememberMe" />
          자동 로그인 유지
        </label>
      )}

      <p className="min-h-5 text-sm text-destructive" role="alert">
        {error}
      </p>

      {isReauth && allowRecovery && rejected && (
        <div className="flex flex-col gap-3 rounded-xl bg-muted p-4">
          <p className="text-sm leading-[21px] text-foreground">
            비밀번호가 기억나지 않으면 휴대폰 인증으로 새로 정할 수 있어요.
          </p>
          <Button
            asChild
            variant="outline"
            className="h-11 rounded-lg bg-background text-[15px] font-bold"
          >
            <Link href={findAccountHref}>비밀번호 재설정하기</Link>
          </Button>
        </div>
      )}

      {/* mt-auto: 여기서부터 아래(CTA·링크)는 화면 하단에 붙는다 */}
      <div className="mt-auto flex flex-col gap-2 pt-6">
        <Button
          type="submit"
          disabled={pending}
          className={cn(
            "h-[52px] rounded-lg text-base font-bold",
            pending && "disabled:bg-primary disabled:text-primary-foreground"
          )}
        >
          {pending ? (
            <Spinner className="size-5" />
          ) : isReauth ? (
            "확인"
          ) : (
            "로그인"
          )}
        </Button>
      </div>
      {!isReauth && allowRecovery && (
        <div className="flex items-center justify-center text-sm">
          <Link
            href={findAccountHref}
            className="flex min-h-11 items-center rounded-md px-2 py-2 text-foreground transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            아이디·비밀번호 찾기
          </Link>
        </div>
      )}
      {isReauth && allowRecovery && (
        <div className="flex items-center justify-center text-sm">
          <Link
            href={findAccountHref}
            className="flex min-h-11 items-center rounded-md px-2 text-foreground transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            비밀번호 찾기
          </Link>
          <span aria-hidden className="text-border">
            |
          </span>
          <Link
            href={`/signin${qs}`}
            className="flex min-h-11 items-center rounded-md px-2 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            다른 계정으로 로그인
          </Link>
        </div>
      )}
      {((isReauth && !allowRecovery) || (!isReauth && hasAccounts)) && (
        <Button
          asChild
          variant="ghost"
          className="h-11 text-sm text-muted-foreground"
        >
          {isReauth ? (
            <Link href={`/signin${qs}`}>다른 계정으로 로그인</Link>
          ) : (
            <Link href={`/${qs}`}>계정 리스트로 돌아가기</Link>
          )}
        </Button>
      )}
    </form>
  )
}

function formatError(input: HTMLInputElement) {
  const missing = input.validity.valueMissing
  if (input.name === "password") {
    return missing
      ? "비밀번호를 입력해주세요."
      : "비밀번호는 8~20자로 입력해주세요."
  }

  return missing
    ? "아이디를 입력해주세요."
    : "아이디는 영문 소문자와 숫자만, 4~20자로 입력해주세요."
}
