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
  } = editor
  const t = useTranslations("almondEditor.auth")
  const pathname = usePathname()
  if (!authRequired) return null
  const countryCode = pathname.split("/")[1] || "kr"
  // 폰·팝업 막힘은 같은 탭으로 로그인한다. 임시본을 먼저 써 두면 돌아와서 작업이 그대로 되살아난다
  const loginInSameTab = async () => {
    await flushDraft({ force: true })
    const back = loginReturnUrl(
      window.location.href,
      afterOfFailure(pendingFailure)
    )

    navigateTo(`/${countryCode}/login?redirect_to=${encodeURIComponent(back)}`)
  }
  const openLogin = () => {
    if (compact) return void loginInSameTab()

    const popup = window.open(
      `/${countryCode}/login?redirect_to=${encodeURIComponent(`/${countryCode}/login-done`)}`,
      "almond-template-login",
      "popup,width=480,height=720"
    )

    if (popup === null) void loginInSameTab()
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
            onClick={openLogin}
          >
            {t("login")}
          </button>
        </div>
      </div>
    </div>
  )
}
