import { getImageProps } from "next/image"

const CONTENT_WIDTH_PX = 1280

// 공용 렌더러(@packages/time-sale-ui)는 어드민도 써서 next/image 를 모른다. 주소만 바꿔 넘긴다.
export function saleProductImage(src: string, columns: number) {
  const { props } = getImageProps({
    src,
    alt: "",
    width: 640,
    height: 640,
    sizes: `(max-width: 1279px) ${Math.ceil(100 / columns)}vw, ${Math.ceil(CONTENT_WIDTH_PX / columns)}px`,
  })

  return { src: props.src, srcSet: props.srcSet, sizes: props.sizes }
}
