// Original AlmondYoung SVGs and Noto Emoji (Apache-2.0). See assets/README.md.
// 무거운 파일이다. 편집기 밖에서는 직접 import 하지 말고 clipart-store 를 쓴다.
import art from "../assets/clipart-data.json"
import { registerClipart } from "./clipart-store"

export const CLIPART_DATA: Record<string, string> = art

// 편집기는 화면의 SVG 를 그대로 내보내므로 처음부터 그림이 있어야 한다. 정적으로 import 하면 바로 올라간다
registerClipart(CLIPART_DATA)
