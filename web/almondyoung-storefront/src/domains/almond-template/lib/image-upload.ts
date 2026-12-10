import { MAX_IMAGE_FILE_BYTES } from "./document"

export const UPLOAD_EDGES = [4000, 3200, 2400, 1600, 1200]

// iOS 사파리가 그리기 문맥을 내주는 캔버스 넓이 상한
const MAX_CANVAS_AREA = 16_777_216

type UploadPlan = "as-is" | "downscale" | "heic" | "unsupported"

type PrepareResult =
  | {
      ok: true
      blob: Blob
      bitmap: ImageBitmap
      pixelWidth: number
      pixelHeight: number
    }
  | { ok: false; reason: "heic" | "unsupported" | "tooLarge" | "unreadable" }

const HEIC_TYPES = new Set([
  "image/heic",
  "image/heif",
  "image/heic-sequence",
  "image/heif-sequence",
])

export function isHeic(file: { type: string; name: string }) {
  return HEIC_TYPES.has(file.type) || /\.(heic|heif)$/i.test(file.name)
}

export function uploadPlan(file: {
  type: string
  name: string
  size: number
}): UploadPlan {
  if (isHeic(file)) return "heic"

  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return "unsupported"

  if (file.size > MAX_IMAGE_FILE_BYTES) return "downscale"

  return "as-is"
}

export function downscaleSize(width: number, height: number, maxEdge: number) {
  const longest = Math.max(width, height)
  if (longest <= maxEdge) return { width, height }

  const ratio = maxEdge / longest

  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  }
}

export function outputType(plan: "downscale" | "heic", inputType: string) {
  if (plan === "heic") return "image/jpeg"

  return inputType === "image/png" || inputType === "image/webp"
    ? "image/png"
    : "image/jpeg"
}

const toBlob = (canvas: HTMLCanvasElement, type: string) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9))

async function reencode(bitmap: ImageBitmap, type: string) {
  const original = { width: bitmap.width, height: bitmap.height }
  const longest = Math.max(original.width, original.height)
  const smaller = UPLOAD_EDGES.filter((edge) => edge < longest).map((edge) =>
    downscaleSize(original.width, original.height, edge)
  )

  const fits = (size: { width: number; height: number }) =>
    size.width * size.height <= MAX_CANVAS_AREA

  for (const size of [original, ...smaller].filter(fits)) {
    const canvas = document.createElement("canvas")
    canvas.width = size.width
    canvas.height = size.height

    try {
      const context = canvas.getContext("2d")
      if (!context) continue

      context.drawImage(bitmap, 0, 0, size.width, size.height)

      const blob = await toBlob(canvas, type)
      if (blob && blob.size <= MAX_IMAGE_FILE_BYTES) return { blob, size }
    } finally {
      // 사파리는 캔버스 메모리를 늦게 돌려줘 크기를 0 으로 비운다
      canvas.width = 0
      canvas.height = 0
    }
  }

  return null
}

export async function prepareUpload(file: File): Promise<PrepareResult> {
  const plan = uploadPlan(file)
  if (plan === "unsupported") return { ok: false, reason: "unsupported" }

  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    return { ok: false, reason: plan === "heic" ? "heic" : "unreadable" }
  }

  if (plan === "as-is")
    return {
      ok: true,
      blob: file,
      bitmap,
      pixelWidth: bitmap.width,
      pixelHeight: bitmap.height,
    }

  try {
    const result = await reencode(bitmap, outputType(plan, file.type))
    if (!result) return { ok: false, reason: "tooLarge" }

    return {
      ok: true,
      blob: result.blob,
      bitmap: await createImageBitmap(result.blob),
      pixelWidth: result.size.width,
      pixelHeight: result.size.height,
    }
  } catch {
    return { ok: false, reason: "unreadable" }
  } finally {
    bitmap.close()
  }
}
