import { useParams, useRouter } from "next/navigation"
import { useTransition } from "react"
import { uploadFile } from "@/lib/api/file/upload"
import { createAlmondDesign } from "@/lib/api/ugc/almond-designs"
import { printSvg } from "../components/print-svg"
import { PRINT_SPECS } from "../lib/catalog"
import { uploadDesignImages } from "../lib/design-images"
import { printsBack, type Design } from "../lib/document"
import { editQuery } from "../lib/edit-link"

type Params = {
  design: Design
  productId: string
  variantId: string
  templateId: string
  flushDraft: (options?: { force?: boolean }) => Promise<void>
  runAuthed: (task: () => Promise<void>, failure: string) => Promise<void>
}

export function useDesignOrder({
  design,
  productId,
  variantId,
  templateId,
  flushDraft,
  runAuthed,
}: Params) {
  const router = useRouter()
  const { countryCode } = useParams<{ countryCode: string }>()
  const [ordering, startTransition] = useTransition()
  const orderDesign = () =>
    startTransition(() =>
      runAuthed(async () => {
        const stored = await uploadDesignImages(design, uploadFile)
        const bleedMm = PRINT_SPECS[stored.kind].bleedMm
        const [frontSvg, backSvg] = await Promise.all([
          printSvg(stored, "front", bleedMm),
          printsBack(stored)
            ? printSvg(stored, "back", bleedMm)
            : Promise.resolve(undefined),
        ])
        const { id } = await createAlmondDesign({
          design: stored,
          frontSvg,
          backSvg,
          templateId: templateId || undefined,
        })

        // 돌아왔을 때 같은 임시본을 이어 열도록 지금 기록을 이어 하기 주소로 바꾼다
        await flushDraft({ force: true })

        const edit = editQuery(window.location.search)

        window.history.replaceState(
          window.history.state,
          "",
          `${window.location.pathname}?${edit}&resume=1`
        )

        router.push(
          `/${countryCode}/products/${productId}?${variantId ? `v_id=${variantId}&` : ""}almond_design=${id}&almond_size=${stored.widthMm}x${stored.heightMm}&almond_edit=${encodeURIComponent(edit)}`
        )
      }, "주문용 시안을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.")
    )

  return { ordering, orderDesign }
}
