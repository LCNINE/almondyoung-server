import { fitWithin } from "./image-budget"

/** 브라우저에서 이미지를 긴 변 2000px 이하 JPEG 로 줄인다. 브라우저가 열지 못하는 형식이면 null. */
export async function shrinkImage(file: File, quality: number): Promise<Blob | null> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    return null
  }
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height)
    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext("2d")
    if (!context) return null
    // 투명 배경(PNG)이 JPEG 에서 검게 나오지 않게 흰 바탕을 먼저 깐다.
    context.fillStyle = "#ffffff"
    context.fillRect(0, 0, width, height)
    context.drawImage(bitmap, 0, 0, width, height)
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality))
  } finally {
    bitmap.close()
  }
}
