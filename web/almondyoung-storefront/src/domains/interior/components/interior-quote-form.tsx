"use client"

import Image from "next/image"
import {
  ArrowLeft,
  Camera,
  Check,
  FileText,
  LayoutPanelLeft,
  Plus,
  X,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import {
  acceptOf,
  convertedArea,
  filesOf,
  isStepReady,
  isUploading,
  MAX_FILES,
  MAX_REFERENCES,
  QUOTE_STEPS,
  quoteFileProblem,
  referenceCount,
  toQuoteRequest,
  type AreaUnit,
  type QuoteDraft,
  type QuoteFile,
} from "@/domains/interior/quote"
import { shrinkImage } from "@/domains/privacy-incident-report/shrink-image"
import {
  confirmInteriorQuoteFile,
  presignInteriorQuoteFile,
  submitInteriorQuote,
} from "@/lib/api/pim/interior-quotes"
import {
  INTERIOR_QUOTE_BUDGETS,
  INTERIOR_QUOTE_LIKES,
  INTERIOR_QUOTE_TIMINGS,
  type InteriorQuoteFileKind,
} from "@/lib/types/dto/interior-quote"
import { cn } from "@/lib/utils"

interface TourChoice {
  id: string
  name: string
  photoUrl?: string
}

interface InteriorQuoteFormProps {
  tours: TourChoice[]
  pickedId?: string
  contactName: string
  customer: { name: string; phone: string }
}

const FIRST_PHOTOS = 7
const MORE_PHOTOS = 12
const DONE = QUOTE_STEPS + 1

const FOCUS =
  "focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none"
const CTA = cn(
  "flex h-[52px] flex-1 items-center justify-center rounded-xl text-[16px] font-bold",
  FOCUS
)
const BACK = cn(
  "flex h-11 w-11 items-center justify-center rounded-full",
  FOCUS
)
const INPUT = cn(
  "border-border placeholder:text-[#b0b3ba] h-14 w-full rounded-xl border bg-white px-4 text-[17px]",
  FOCUS
)

const isUnauthorized = (error: unknown) => {
  const { digest, message } = error as Error & { digest?: string }

  return digest === "UNAUTHORIZED" || message === "UNAUTHORIZED"
}

async function upload(
  original: File,
  kind: InteriorQuoteFileKind
): Promise<string> {
  // 시공사 메일 본문에 바로 보이는 사진이다. 원본은 무겁거나 메일 앱이 못 여는 HEIC 일 수 있다
  const small =
    (kind === "site" || kind === "reference") &&
    original.type.startsWith("image/")
      ? await shrinkImage(original, 0.85)
      : null
  const file = small
    ? new File([small], original.name.replace(/\.[^.]*$/, "") + ".jpg", {
        type: small.type,
      })
    : original

  const presigned = await presignInteriorQuoteFile({
    fileName: file.name,
    size: file.size,
    mimeType: file.type,
  })
  if ("error" in presigned) throw new Error(presigned.error)

  const put = await fetch(presigned.uploadUrl, {
    method: "PUT",
    headers: presigned.headers,
    body: file,
  })
  if (!put.ok) throw new Error(`upload failed (${put.status})`)

  const confirmed = await confirmInteriorQuoteFile(presigned.fileId)
  if ("error" in confirmed) throw new Error(confirmed.error)

  return presigned.fileId
}

export function InteriorQuoteForm({
  tours,
  pickedId,
  contactName,
  customer,
}: InteriorQuoteFormProps) {
  const t = useTranslations("interior.quote")
  const [step, setStep] = useState(1)
  const [shown, setShown] = useState(FIRST_PHOTOS)
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState<QuoteDraft>(() => ({
    id: crypto.randomUUID(),
    tourIds: pickedId ? [pickedId] : [],
    likes: [],
    region: "",
    area: "",
    unit: "pyeong",
    timing: null,
    budget: null,
    note: "",
    name: customer.name,
    phone: customer.phone,
    consent: false,
    files: [],
  }))
  const patch = (next: Partial<QuoteDraft>) =>
    setDraft((current) => ({ ...current, ...next }))

  // 로그인이 풀린 오류는 화면 밖 공통 처리로 넘긴다
  if (failure) throw failure

  // 휴대폰의 뒤로 가기가 적던 내용을 버리지 않고 앞 단계로 가게 한다
  useEffect(() => {
    const onPop = (event: PopStateEvent) =>
      setStep((current) =>
        current === DONE ? DONE : (event.state?.quoteStep ?? 1)
      )

    window.addEventListener("popstate", onPop)

    return () => window.removeEventListener("popstate", onPop)
  }, [])

  useEffect(() => {
    bodyRef.current?.scrollTo(0, 0)
    bodyRef.current?.querySelector("h1")?.focus()
  }, [step])

  const goNext = () => {
    window.history.pushState({ quoteStep: step + 1 }, "")
    setStep(step + 1)
  }

  const addFiles = (kind: InteriorQuoteFileKind, picked: File[]) => {
    const room =
      kind === "reference"
        ? MAX_REFERENCES - referenceCount(draft)
        : MAX_FILES[kind] - filesOf(draft, kind).length

    if (picked.length > room) {
      toast.error(kind === "reference" ? t("look.full") : t("error.many"))
    }

    for (const file of picked.slice(0, Math.max(0, room))) {
      const problem = quoteFileProblem(kind, file)

      if (problem) {
        toast.error(t(`error.${problem}`))
        continue
      }

      const key = crypto.randomUUID()
      const entry: QuoteFile = {
        key,
        kind,
        name: file.name,
        previewUrl:
          kind === "reference" ? URL.createObjectURL(file) : undefined,
      }
      setDraft((current) => ({ ...current, files: [...current.files, entry] }))

      upload(file, kind)
        .then((fileId) =>
          setDraft((current) => ({
            ...current,
            files: current.files.map((item) =>
              item.key === key ? { ...item, fileId } : item
            ),
          }))
        )
        .catch((error: unknown) => {
          if (isUnauthorized(error)) {
            setFailure(error)
            return
          }

          removeFile(entry)
          toast.error(t("error.upload"))
        })
    }
  }

  const removeFile = (file: QuoteFile) => {
    if (file.previewUrl) URL.revokeObjectURL(file.previewUrl)
    setDraft((current) => ({
      ...current,
      files: current.files.filter((item) => item.key !== file.key),
    }))
  }

  const toggleTour = (id: string) => {
    if (draft.tourIds.includes(id)) {
      patch({ tourIds: draft.tourIds.filter((item) => item !== id) })
    } else if (referenceCount(draft) >= MAX_REFERENCES) {
      toast.error(t("look.full"))
    } else {
      patch({ tourIds: [...draft.tourIds, id] })
    }
  }

  const submit = async () => {
    const request = toQuoteRequest(draft)
    if (!request) return

    setSending(true)
    try {
      const result = await submitInteriorQuote(request)

      if ("error" in result) {
        toast.error(result.error)
      } else {
        setStep(DONE)
      }
    } catch (error: unknown) {
      if (isUnauthorized(error)) {
        setFailure(error)
      } else {
        toast.error(t("error.submit"))
      }
    } finally {
      setSending(false)
    }
  }

  const ready = isStepReady(draft, step)
  const last = step === QUOTE_STEPS
  const waiting = last && isUploading(draft)
  const blocked = !ready || waiting || sending
  const converted = convertedArea(draft.area, draft.unit)
  const references = filesOf(draft, "reference")

  if (step === DONE) {
    return (
      <Frame>
        <div
          ref={bodyRef}
          className="flex flex-1 flex-col items-center justify-center px-5 pb-20 text-center"
        >
          <span className="bg-primary flex h-16 w-16 items-center justify-center rounded-full text-white">
            <Check aria-hidden className="h-8 w-8" />
          </span>
          <h1
            tabIndex={-1}
            className="mt-6 text-[24px] leading-[33px] font-bold outline-none"
          >
            {t("done.title", { name: contactName })}
          </h1>
          <p className="text-muted-foreground mt-1.5 text-[15px] leading-[22px]">
            {t("done.sub", { phone: draft.phone })}
          </p>
        </div>
        <Footer>
          <LocalizedClientLink
            href="/interior"
            className={cn(CTA, "bg-primary text-white")}
          >
            {t("done.ok")}
          </LocalizedClientLink>
        </Footer>
      </Frame>
    )
  }

  return (
    <Frame>
      <header className="flex h-14 shrink-0 items-center gap-2 pr-4 pl-2">
        {step === 1 ? (
          <LocalizedClientLink
            href={pickedId ? `/interior/${pickedId}` : "/interior"}
            aria-label={t("back")}
            className={BACK}
          >
            <ArrowLeft aria-hidden className="h-[22px] w-[22px]" />
          </LocalizedClientLink>
        ) : (
          <button
            type="button"
            aria-label={t("back")}
            onClick={() => window.history.back()}
            className={BACK}
          >
            <ArrowLeft aria-hidden className="h-[22px] w-[22px]" />
          </button>
        )}
        <div aria-hidden className="bg-secondary h-1 flex-1 rounded-full">
          <div
            className="bg-primary h-1 rounded-full transition-[width] motion-reduce:transition-none"
            style={{ width: `${(step / QUOTE_STEPS) * 100}%` }}
          />
        </div>
        <span className="text-muted-foreground text-[13px]">
          {t("progress", { step, total: QUOTE_STEPS })}
        </span>
      </header>

      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {step === 1 && (
          <>
            <Title title={t("look.title")} sub={t("look.sub")} />
            <div className="mt-5 grid grid-cols-3 gap-2">
              {tours.slice(0, shown).map((tour) => {
                const on = draft.tourIds.includes(tour.id)

                return (
                  <button
                    key={tour.id}
                    type="button"
                    aria-pressed={on}
                    aria-label={tour.name}
                    onClick={() => toggleTour(tour.id)}
                    className={cn(
                      "bg-secondary relative aspect-square overflow-hidden rounded-xl",
                      FOCUS
                    )}
                  >
                    {tour.photoUrl && (
                      <Image
                        src={tour.photoUrl}
                        alt=""
                        fill
                        sizes="180px"
                        className="object-cover"
                      />
                    )}
                    {on && <PickedMark />}
                  </button>
                )
              })}
              {references.map((file) => (
                <button
                  key={file.key}
                  type="button"
                  aria-pressed
                  aria-label={t("remove", { name: t("look.ownAlt") })}
                  onClick={() => removeFile(file)}
                  className={cn(
                    "bg-secondary relative aspect-square overflow-hidden rounded-xl",
                    FOCUS
                  )}
                >
                  {/* 방금 고른 기기 안 사진(blob)이라 next/image 로 줄일 수 없다 */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={file.previewUrl}
                    alt=""
                    className={cn(
                      "h-full w-full object-cover",
                      !file.fileId && "opacity-50"
                    )}
                  />
                  <PickedMark />
                </button>
              ))}
              {shown < tours.length && (
                <button
                  type="button"
                  onClick={() => setShown(shown + MORE_PHOTOS)}
                  className={cn(
                    "bg-secondary aspect-square rounded-xl text-[14px] font-bold",
                    FOCUS
                  )}
                >
                  {t("look.more")}
                </button>
              )}
              <FilePicker
                kind="reference"
                onPick={addFiles}
                className="border-border flex aspect-square flex-col items-center justify-center gap-1.5 rounded-xl border-[1.5px] text-[13px] font-bold"
              >
                <Plus aria-hidden className="h-[22px] w-[22px]" />
                {t("look.own")}
              </FilePicker>
            </div>
            <p className="text-muted-foreground mt-2.5 text-[13px] leading-[18px]">
              {t("look.ownHint")}
            </p>
            {ready && (
              <Choices
                className="mt-5"
                label={t("look.likes")}
                options={INTERIOR_QUOTE_LIKES.map((value) => ({
                  value,
                  text: t(`likes.${value}`),
                }))}
                isOn={(value) => draft.likes.includes(value)}
                onPick={(value) =>
                  patch({
                    likes: draft.likes.includes(value)
                      ? draft.likes.filter((item) => item !== value)
                      : [...draft.likes, value],
                  })
                }
              />
            )}
          </>
        )}

        {step === 2 && (
          <>
            <Title title={t("place.title")} sub={t("place.sub")} />
            <Label htmlFor="quote-region" className="mt-7">
              {t("place.region")}
            </Label>
            <input
              id="quote-region"
              value={draft.region}
              maxLength={100}
              placeholder={t("place.regionHint")}
              onChange={(event) => patch({ region: event.target.value })}
              className={INPUT}
            />
            <Label htmlFor="quote-area" className="mt-6">
              {t("place.area")}
            </Label>
            <div className="flex gap-2">
              <input
                id="quote-area"
                inputMode="decimal"
                value={draft.area}
                maxLength={7}
                placeholder={t("place.areaHint")}
                onChange={(event) =>
                  patch({ area: event.target.value.replace(/[^0-9.]/g, "") })
                }
                className={cn(INPUT, "min-w-0 flex-1")}
              />
              <div className="bg-secondary flex rounded-xl p-1">
                {(["pyeong", "m2"] satisfies AreaUnit[]).map((unit) => (
                  <button
                    key={unit}
                    type="button"
                    aria-pressed={draft.unit === unit}
                    onClick={() => patch({ unit })}
                    className={cn(
                      "h-12 w-14 rounded-lg text-[16px]",
                      draft.unit === unit && "bg-white font-bold",
                      FOCUS
                    )}
                  >
                    {unit === "pyeong" ? t("place.pyeong") : "㎡"}
                  </button>
                ))}
              </div>
            </div>
            <p
              aria-live="polite"
              className="text-muted-foreground mt-2 min-h-5 text-[14px] leading-5"
            >
              {converted !== null &&
                t(draft.unit === "pyeong" ? "place.toM2" : "place.toPyeong", {
                  value: converted,
                })}
            </p>
            <FileCard
              className="mt-4"
              kind="lease"
              icon={<FileText aria-hidden className="h-6 w-6 shrink-0" />}
              files={filesOf(draft, "lease")}
              title={t("place.lease")}
              hint={t("place.leaseHint")}
              doneTitle={t("place.leaseDone")}
              doneHint={t("place.leaseDoneHint")}
              onPick={addFiles}
              onRemove={removeFile}
            />
          </>
        )}

        {step === 3 && (
          <>
            <Title title={t("now.title")} sub={t("now.sub")} />
            <div className="mt-7 flex flex-col gap-2.5">
              <FileCard
                kind="site"
                icon={<Camera aria-hidden className="h-6 w-6 shrink-0" />}
                files={filesOf(draft, "site")}
                title={t("now.site")}
                hint={t("now.siteHint")}
                onPick={addFiles}
                onRemove={removeFile}
              />
              <FileCard
                kind="plan"
                icon={
                  <LayoutPanelLeft aria-hidden className="h-6 w-6 shrink-0" />
                }
                files={filesOf(draft, "plan")}
                title={t("now.plan")}
                hint={t("now.planHint")}
                onPick={addFiles}
                onRemove={removeFile}
              />
            </div>
          </>
        )}

        {step === 4 && (
          <>
            <Title title={t("plan.title")} sub={t("plan.sub")} />
            <Choices
              className="mt-7"
              label={t("plan.timing")}
              options={INTERIOR_QUOTE_TIMINGS.map((value) => ({
                value,
                text: t(`timings.${value}`),
              }))}
              isOn={(value) => draft.timing === value}
              onPick={(timing) => patch({ timing })}
            />
            <Choices
              className="mt-8"
              label={t("plan.budget")}
              options={INTERIOR_QUOTE_BUDGETS.map((value) => ({
                value,
                text: t(`budgets.${value}`),
              }))}
              isOn={(value) => draft.budget === value}
              onPick={(budget) => patch({ budget })}
            />
          </>
        )}

        {step === 5 && (
          <>
            <Title
              title={t("me.title")}
              sub={customer.name || customer.phone ? t("me.sub") : undefined}
            />
            <Label htmlFor="quote-name" className="mt-7">
              {t("me.name")}
            </Label>
            <input
              id="quote-name"
              autoComplete="name"
              value={draft.name}
              maxLength={50}
              onChange={(event) => patch({ name: event.target.value })}
              className={INPUT}
            />
            <Label htmlFor="quote-phone" className="mt-5">
              {t("me.phone")}
            </Label>
            <input
              id="quote-phone"
              type="tel"
              autoComplete="tel-national"
              value={draft.phone}
              maxLength={13}
              placeholder="010-0000-0000"
              onChange={(event) => patch({ phone: event.target.value })}
              className={INPUT}
            />
            <Label htmlFor="quote-note" className="mt-5">
              {t("me.note")}{" "}
              <span className="text-muted-foreground font-normal">
                {t("me.optional")}
              </span>
            </Label>
            <input
              id="quote-note"
              value={draft.note}
              maxLength={1000}
              placeholder={t("me.noteHint")}
              onChange={(event) => patch({ note: event.target.value })}
              className={INPUT}
            />
            <label className="mt-6 flex min-h-11 items-start gap-2.5 text-[14px] leading-[22px]">
              <span className="relative h-[22px] w-[22px] shrink-0">
                <input
                  type="checkbox"
                  checked={draft.consent}
                  onChange={(event) => patch({ consent: event.target.checked })}
                  className={cn(
                    "checked:border-primary checked:bg-primary block h-[22px] w-[22px] appearance-none rounded-md border-[1.5px] border-[#b0b3ba] bg-white",
                    FOCUS
                  )}
                />
                {draft.consent && (
                  <Check
                    aria-hidden
                    className="pointer-events-none absolute inset-0 m-auto h-4 w-4 text-white"
                    strokeWidth={3}
                  />
                )}
              </span>
              {t("me.consent", { name: contactName })}
            </label>
            <details className="text-muted-foreground pl-8 text-[13px] leading-5">
              <summary className={cn("w-fit cursor-pointer underline", FOCUS)}>
                {t("me.detail")}
              </summary>
              <ul className="mt-2 flex flex-col gap-1">
                <li>{t("me.detailWho", { name: contactName })}</li>
                <li>{t("me.detailWhat")}</li>
                <li>{t("me.detailWhy")}</li>
                <li>{t("me.detailKeep")}</li>
                <li>{t("me.detailNo")}</li>
              </ul>
            </details>
          </>
        )}
      </div>

      <Footer>
        {step === 3 && !ready && (
          <button
            type="button"
            onClick={goNext}
            className={cn(CTA, "bg-secondary w-[110px] flex-none")}
          >
            {t("skip")}
          </button>
        )}
        <button
          type="button"
          disabled={blocked}
          onClick={last ? submit : goNext}
          className={cn(
            CTA,
            blocked ? "bg-secondary text-[#8a8d94]" : "bg-primary text-white"
          )}
        >
          {sending
            ? t("sending")
            : waiting && ready
              ? t("uploading")
              : last
                ? t("submit")
                : t("next")}
        </button>
      </Footer>
    </Frame>
  )
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="text-foreground mx-auto flex h-dvh w-full max-w-[560px] flex-col bg-white break-keep">
      {children}
    </div>
  )
}

function Footer({ children }: { children: ReactNode }) {
  return (
    <div className="flex shrink-0 gap-2 px-5 pt-2 pb-[max(20px,env(safe-area-inset-bottom))]">
      {children}
    </div>
  )
}

function Title({ title, sub }: { title: string; sub?: string }) {
  return (
    <>
      <h1
        tabIndex={-1}
        className="text-[24px] leading-[33px] font-bold outline-none"
      >
        {title}
      </h1>
      {sub && (
        <p className="text-muted-foreground mt-1.5 text-[14px] leading-5">
          {sub}
        </p>
      )}
    </>
  )
}

function Label({
  htmlFor,
  className,
  children,
}: {
  htmlFor: string
  className?: string
  children: ReactNode
}) {
  return (
    <label
      htmlFor={htmlFor}
      className={cn("mb-2 block text-[14px] leading-5 font-bold", className)}
    >
      {children}
    </label>
  )
}

function PickedMark() {
  return (
    <>
      <span className="border-ink absolute inset-0 rounded-xl border-[3px]" />
      <CheckDot className="absolute top-2 right-2" />
    </>
  )
}

function CheckDot({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "bg-primary flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-white",
        className
      )}
    >
      <Check aria-hidden className="h-4 w-4" />
    </span>
  )
}

function Choices<T extends string>({
  label,
  options,
  isOn,
  onPick,
  className,
}: {
  label: string
  options: { value: T; text: string }[]
  isOn: (value: T) => boolean
  onPick: (value: T) => void
  className?: string
}) {
  const labelId = useId()

  return (
    <div role="group" aria-labelledby={labelId} className={className}>
      <p id={labelId} className="mb-2 text-[14px] leading-5 font-bold">
        {label}
      </p>
      <div className="flex flex-wrap gap-2">
        {options.map(({ value, text }) => (
          <button
            key={value}
            type="button"
            aria-pressed={isOn(value)}
            onClick={() => onPick(value)}
            className={cn(
              "h-11 rounded-full border-[1.5px] bg-white px-4 text-[15px]",
              isOn(value) ? "border-ink font-bold" : "border-border",
              FOCUS
            )}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  )
}

function FilePicker({
  kind,
  onPick,
  className,
  children,
}: {
  kind: InteriorQuoteFileKind
  onPick: (kind: InteriorQuoteFileKind, files: File[]) => void
  className?: string
  children: ReactNode
}) {
  return (
    <label
      className={cn(
        "focus-within:ring-ring cursor-pointer bg-white focus-within:ring-2",
        className
      )}
    >
      <input
        type="file"
        multiple
        accept={acceptOf(kind)}
        className="sr-only"
        onChange={(event) => {
          onPick(kind, Array.from(event.target.files ?? []))
          event.target.value = ""
        }}
      />
      {children}
    </label>
  )
}

function FileCard({
  kind,
  icon,
  files,
  title,
  hint,
  doneTitle = title,
  doneHint,
  onPick,
  onRemove,
  className,
}: {
  kind: InteriorQuoteFileKind
  icon: ReactNode
  files: QuoteFile[]
  title: string
  hint: string
  doneTitle?: string
  doneHint?: string
  onPick: (kind: InteriorQuoteFileKind, files: File[]) => void
  onRemove: (file: QuoteFile) => void
  className?: string
}) {
  const t = useTranslations("interior.quote")
  const uploading = files.some((file) => !file.fileId)
  const done = files.length > 0 && !uploading

  return (
    <div className={className}>
      <FilePicker
        kind={kind}
        onPick={onPick}
        className={cn(
          "flex min-h-[84px] items-center gap-3.5 rounded-xl border-[1.5px] px-4 py-3.5",
          done ? "border-ink" : "border-border"
        )}
      >
        {icon}
        <span className="flex-1">
          <span className="block text-[16px] leading-[22px] font-bold">
            {done ? doneTitle : title}
          </span>
          <span
            aria-live="polite"
            className="text-muted-foreground mt-0.5 block text-[13px] leading-[18px]"
          >
            {uploading
              ? t("uploading")
              : done
                ? (doneHint ?? t("now.count", { count: files.length }))
                : hint}
          </span>
        </span>
        {done && <CheckDot />}
      </FilePicker>
      {files.length > 0 && (
        <ul className="mt-1">
          {files.map((file) => (
            <li
              key={file.key}
              className="text-muted-foreground flex items-center text-[13px]"
            >
              <span className="min-w-0 flex-1 truncate pl-1">{file.name}</span>
              <button
                type="button"
                aria-label={t("remove", { name: file.name })}
                onClick={() => onRemove(file)}
                className={cn(
                  "flex h-11 w-11 items-center justify-center rounded-full",
                  FOCUS
                )}
              >
                <X aria-hidden className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
