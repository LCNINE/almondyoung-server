import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import {
  afterOfFailure,
  loginReturnUrl,
  navigateTo,
} from "../../../lib/edit-link"

export function AuthDialog({ editor }: { editor: AlmondEditor }) {
  const {
    authRequired,
    retryPending,
    dismissAuth,
    pendingFailure,
    compact,
    flushDraft,
    setMessage,
    mode,
  } = editor
  const t = useTranslations("almondEditor.auth")
  const pathname = usePathname()

  if (!authRequired) return null

  const countryCode = pathname.split("/")[1] || "kr"
  const openPopup = () =>
    window.open(
      `/${countryCode}/login?redirect_to=${encodeURIComponent(`/${countryCode}/login-done`)}`,
      "almond-template-login",
      "popup,width=480,height=720"
    )
  // 임시본이 실제로 기록됐을 때만 떠난다. 돌아와서 작업이 되살아나는 건 그 기록 덕이다
  const loginInSameTab = async () => {
    const after = afterOfFailure(pendingFailure)

    // 이어서 할 일이 없으면 아직 불러오지 못한 시안 위에 빈 임시본을 덮지 않도록 강제로 쓰지 않는다
    if (!(await flushDraft({ force: after !== null }))) return false

    const back = loginReturnUrl(window.location.href, after)

    navigateTo(`/${countryCode}/login?redirect_to=${encodeURIComponent(back)}`)

    return true
  }
  const openLogin = async () => {
    // 디자이너는 임시본이 없어 떠나면 작업을 잃으므로 팝업만 쓴다
    if (mode !== "customer") {
      if (openPopup() === null) setMessage(t("popupBlocked"), { sticky: true })

      return
    }

    if (compact && (await loginInSameTab())) return
    if (openPopup() !== null) return
    if (!compact && (await loginInSameTab())) return

    setMessage(t("draftFailed"), { sticky: true })
  }
  const touch = compact ? " min-h-11" : ""

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("ariaLabel")}
      className="absolute inset-0 z-40 flex items-center justify-center bg-black/40 p-4"
    >
      <div className="w-[420px] max-w-[95vw] bg-white p-5 shadow-xl">
        <h2 className="mb-2 text-lg font-bold">{t("title")}</h2>
        <p className="text-sm text-slate-600">{t("description")}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            className={`border px-3 py-2 text-sm${touch}`}
            onClick={dismissAuth}
          >
            {t("close")}
          </button>
          <button
            className={`border px-3 py-2 text-sm${touch}`}
            onClick={() => void retryPending()}
          >
            {t("retry")}
          </button>
          <button
            className={`bg-slate-900 px-4 py-2 text-sm font-semibold text-white${touch}`}
            onClick={() => void openLogin()}
          >
            {t("login")}
          </button>
        </div>
      </div>
    </div>
  )
}
