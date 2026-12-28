"use client"

import Image from "next/image"
import { useState } from "react"
import { getThumbnailUrl } from "@/lib/utils/get-thumbnail-url"

export function PopupImage({
  fileId,
  alt,
  width,
}: {
  fileId: string
  alt: string
  width: number
}) {
  // 최적화할 수 없는 형식(SVG 등)이 올라와도 팝업이 비지 않게 원본으로 되돌린다
  const [unoptimized, setUnoptimized] = useState(false)

  return (
    <Image
      src={getThumbnailUrl(fileId)}
      alt={alt}
      // 실제 비율은 받은 이미지가 정한다(h-auto)
      width={width}
      height={width}
      sizes={`(max-width: ${width}px) 100vw, ${width}px`}
      loading="eager"
      className="block h-auto w-full"
      unoptimized={unoptimized}
      onError={() => setUnoptimized(true)}
    />
  )
}
