"use client"

import { Camera, X } from "lucide-react"
import { useEffect, useRef, useState, useTransition } from "react"
import { useTranslations } from "next-intl"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { useUser } from "@/contexts/user-context"
import { submitPrivacyIncidentReport } from "@/lib/api/ugc/privacy-incident-report"
import { MAX_IMAGES, prepareImages } from "../image-budget"
import { isKoreanMobile, toLocalMobile } from "../report-fields"
import { shrinkImage } from "../shrink-image"
import { ConsentDetails } from "./consent-details"
import { ReportDone } from "./report-done"

const NAME_MAX = 50
const DAMAGE_MAX = 2000

interface Capture {
  id: string
  file: File
  previewUrl: string
}

type ErrorKey =
  | "nameRequired"
  | "phoneInvalid"
  | "captureRequired"
  | "consentRequired"
  | "imageUnreadable"
  | "imageTooLarge"
  | "tooManyImages"
  | "rateLimited"
  | "unavailable"

export function ReportForm() {
  const { user } = useUser()
  const t = useTranslations("privacyIncidentReport.form")
  const tError = useTranslations("privacyIncidentReport.error")
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(user?.username ?? "")
  const [phone, setPhone] = useState(toLocalMobile(user?.profile?.phoneNumber))
  const [damage, setDamage] = useState("")
  const [consent, setConsent] = useState(false)
  const [showConsent, setShowConsent] = useState(false)
  const [captures, setCaptures] = useState<Capture[]>([])
  // 줄인 결과. captures 와 같은 순서다.
  const [prepared, setPrepared] = useState<Blob[]>([])
  const [isPreparing, setIsPreparing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [isPending, startTransition] = useTransition()

  // 화면을 떠날 때 미리보기 주소를 놓아준다.
  const capturesRef = useRef(captures)
  capturesRef.current = captures
  useEffect(
    () => () => capturesRef.current.forEach((c) => URL.revokeObjectURL(c.previewUrl)),
    []
  )

  const fail = (key: ErrorKey) => setError(tError(key))

  const handleSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? [])
    e.target.value = ""
    if (picked.length === 0) return
    setError(null)
    if (captures.length + picked.length > MAX_IMAGES) return fail("tooManyImages")

    // 새로 고른 것까지 합쳐 다시 줄인다 — 합계 한도가 전체에 걸리기 때문이다.
    setIsPreparing(true)
    const files = [...captures.map((c) => c.file), ...picked]
    const result = await prepareImages(files, shrinkImage)
    setIsPreparing(false)
    if (!result.ok) {
      return fail(result.reason === "unreadable" ? "imageUnreadable" : "imageTooLarge")
    }
    setPrepared(result.blobs)
    setCaptures([
      ...captures,
      ...picked.map((file) => ({
        id: crypto.randomUUID(),
        file,
        previewUrl: URL.createObjectURL(file),
      })),
    ])
  }

  const handleRemove = (id: string) => {
    const index = captures.findIndex((c) => c.id === id)
    if (index < 0) return
    URL.revokeObjectURL(captures[index].previewUrl)
    setCaptures(captures.filter((c) => c.id !== id))
    setPrepared(prepared.filter((_, i) => i !== index))
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (isPending || isPreparing) return
    if (name.trim().length === 0) return fail("nameRequired")
    if (!isKoreanMobile(phone)) return fail("phoneInvalid")
    if (prepared.length === 0) return fail("captureRequired")
    if (!consent) return fail("consentRequired")
    setError(null)

    const formData = new FormData()
    formData.append("name", name.trim())
    formData.append("phoneNumber", phone)
    formData.append("damageDescription", damage)
    formData.append("consent", "true")
    prepared.forEach((blob, index) =>
      formData.append("images", blob, `capture-${index + 1}.jpg`)
    )

    startTransition(async () => {
      const result = await submitPrivacyIncidentReport(formData).catch(
        () => ({ ok: false, reason: "unavailable" }) as const
      )
      if (result.ok) return setDone(true)
      if (result.reason === "invalid") {
        return setError(result.message ?? tError("unavailable"))
      }
      fail(result.reason === "rate_limited" ? "rateLimited" : "unavailable")
    })
  }

  const handleAgain = () => {
    captures.forEach((c) => URL.revokeObjectURL(c.previewUrl))
    setCaptures([])
    setPrepared([])
    setDamage("")
    setConsent(false)
    setError(null)
    setDone(false)
  }

  if (done) return <ReportDone onAgain={handleAgain} />

  const busy = isPending || isPreparing

  return (
    <form onSubmit={handleSubmit} className="space-y-6" noValidate>
      <div className="space-y-2">
        <Label htmlFor="report-name">{t("name")}</Label>
        <Input
          id="report-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={NAME_MAX}
          autoComplete="name"
          disabled={isPending}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="report-phone">{t("phone")}</Label>
        <Input
          id="report-phone"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          inputMode="tel"
          autoComplete="tel"
          placeholder="010-0000-0000"
          maxLength={20}
          aria-describedby="report-phone-hint"
          disabled={isPending}
        />
        <p id="report-phone-hint" className="text-muted-foreground text-xs">
          {t("phoneHint")}
        </p>
      </div>

      <div className="space-y-2">
        <div className="flex items-baseline gap-2">
          <Label>{t("capture")}</Label>
          <span className="text-muted-foreground text-xs">{t("captureHint")}</span>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={handleSelect}
          disabled={busy}
        />
        <div className="flex flex-wrap gap-3">
          {captures.map((capture) => (
            <div
              key={capture.id}
              className="border-border relative size-24 overflow-hidden rounded-lg border"
            >
              {/* 방금 고른 로컬 파일의 미리보기라 next/image 최적화 대상이 아니다 */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={capture.previewUrl}
                alt=""
                className="size-full object-cover"
              />
              <button
                type="button"
                onClick={() => handleRemove(capture.id)}
                aria-label={t("removeCapture")}
                disabled={busy}
                className="absolute top-1 right-1 flex size-6 items-center justify-center rounded-full bg-black/60 text-white"
              >
                <X className="size-4" aria-hidden />
              </button>
            </div>
          ))}
          {captures.length < MAX_IMAGES && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy}
              className="border-border text-muted-foreground hover:bg-muted flex size-24 flex-col items-center justify-center gap-1 rounded-lg border border-dashed text-xs disabled:opacity-50"
            >
              <Camera className="size-6" aria-hidden />
              {t("addCapture")}
            </button>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-baseline gap-2">
          <Label htmlFor="report-damage">{t("damage")}</Label>
          <span className="text-muted-foreground text-xs">{t("damageHint")}</span>
        </div>
        <Textarea
          id="report-damage"
          value={damage}
          onChange={(e) => setDamage(e.target.value)}
          maxLength={DAMAGE_MAX}
          rows={5}
          placeholder={t("damagePlaceholder")}
          disabled={isPending}
        />
      </div>

      <div className="space-y-3">
        <div className="flex items-start gap-2">
          <Checkbox
            id="report-consent"
            checked={consent}
            onCheckedChange={(checked) => setConsent(checked === true)}
            disabled={isPending}
            className="mt-0.5"
          />
          <Label htmlFor="report-consent" className="leading-5 font-normal">
            {t("consent")}
          </Label>
          <button
            type="button"
            onClick={() => setShowConsent((open) => !open)}
            aria-expanded={showConsent}
            className="text-muted-foreground ml-auto shrink-0 text-sm underline"
          >
            {t("consentToggle")}
          </button>
        </div>
        {showConsent && <ConsentDetails />}
      </div>

      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}

      <Button type="submit" size="lg" className="w-full" disabled={busy}>
        {isPending ? t("submitting") : t("submit")}
      </Button>
    </form>
  )
}
