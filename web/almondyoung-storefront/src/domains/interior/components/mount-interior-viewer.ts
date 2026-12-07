import * as THREE from "three"
import { OrbitControls } from "three/addons/controls/OrbitControls.js"
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js"
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js"
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js"

type InteriorViewerOptions = {
  src: string
  onProgress: (ratio: number) => void
  onReady: () => void
  onError: () => void
}

const EYE_HEIGHT = 1.6
const TAP_SLOP_PX = 6
const MOVE_SPEED = 0.12
const DRACO_DECODER_PATH =
  "https://www.gstatic.com/draco/versioned/decoders/1.5.7/"

function disposeModel(root: THREE.Object3D) {
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return

    object.geometry.dispose()
    const materials: THREE.Material[] = [object.material].flat()
    materials.forEach((material) => {
      Object.values(material).forEach((value) => {
        if (!(value instanceof THREE.Texture)) return

        // dispose 는 GPU 쪽만 비운다. 풀어 둔 이미지는 직접 닫아야 저사양 폰 메모리가 돌아온다
        if (value.image instanceof ImageBitmap) value.image.close()
        value.dispose()
      })
      material.dispose()
    })
  })
}

// ponytail: 시작 위치는 공간 한가운데 눈높이다. 매장마다 입구에서 시작해야 하면 GLB 에 start 라는 빈 객체를 두게 하고 그걸 읽는다
export function mountInteriorViewer(
  container: HTMLElement,
  { src, onProgress, onReady, onError }: InteriorViewerOptions
): () => void {
  const renderer = new THREE.WebGLRenderer({
    antialias: window.devicePixelRatio < 2,
    powerPreference: "high-performance",
  })
  // 저사양 폰에서 픽셀 수가 프레임을 잡아먹어 1.5배에서 자른다
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5))
  renderer.domElement.style.touchAction = "none"
  // ponytail: GPU 가 컨텍스트를 빼앗으면 복구하지 않고 사진으로 돌린다. 자주 보이면 webglcontextrestored 에서 다시 그린다
  const onContextLost = () => onError()
  renderer.domElement.addEventListener("webglcontextlost", onContextLost)
  container.append(renderer.domElement)

  const scene = new THREE.Scene()
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8a8a, 2))
  const camera = new THREE.PerspectiveCamera(70, 1, 0.05, 200)

  // 눈앞 아주 가까운 점을 돌리면 그 자리에서 고개를 돌려 둘러보는 것처럼 움직인다
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enablePan = false
  controls.enableZoom = false
  controls.rotateSpeed = -0.35

  const render = () => renderer.render(scene, camera)
  controls.addEventListener("change", render)

  const resize = () => {
    const { clientWidth, clientHeight } = container

    if (!clientWidth || !clientHeight) return

    renderer.setSize(clientWidth, clientHeight)
    camera.aspect = clientWidth / clientHeight
    camera.updateProjectionMatrix()
    render()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(container)

  let floorY = 0
  let moveFrame = 0
  const destination = new THREE.Vector3()

  const placeCamera = (position: THREE.Vector3) => {
    const look = new THREE.Vector3()
    camera.getWorldDirection(look)
    camera.position.copy(position)
    controls.target.copy(position).addScaledVector(look, 0.01)
    controls.update()
  }

  const step = () => {
    const next = camera.position.clone().lerp(destination, MOVE_SPEED)
    const arrived = next.distanceTo(destination) < 0.01

    placeCamera(arrived ? destination : next)
    moveFrame = arrived ? 0 : requestAnimationFrame(step)
  }

  // 바닥을 누르면 그 자리로 걸어간다. 끌다가 제자리로 돌아온 것과 두 손가락은 이동으로 치지 않는다
  const raycaster = new THREE.Raycaster()
  let tap: { id: number; x: number; y: number } | null = null
  const onPointerDown = (event: PointerEvent) => {
    tap = tap
      ? null
      : { id: event.pointerId, x: event.clientX, y: event.clientY }
  }
  const onPointerMove = (event: PointerEvent) => {
    if (
      tap?.id === event.pointerId &&
      Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > TAP_SLOP_PX
    )
      tap = null
  }
  const cancelTap = () => {
    tap = null
  }
  const onPointerUp = (event: PointerEvent) => {
    const tapped = tap?.id === event.pointerId
    tap = null

    if (!tapped) return

    const rect = renderer.domElement.getBoundingClientRect()
    const pointer = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    )
    raycaster.setFromCamera(pointer, camera)
    const hit = raycaster.intersectObjects(scene.children, true)[0]
    const normal = hit?.face?.normal
      .clone()
      .transformDirection(hit.object.matrixWorld)

    if (!hit || !normal || normal.y < 0.7) return

    destination.set(hit.point.x, floorY + EYE_HEIGHT, hit.point.z)
    cancelAnimationFrame(moveFrame)
    moveFrame = requestAnimationFrame(step)
  }
  renderer.domElement.addEventListener("pointerdown", onPointerDown)
  renderer.domElement.addEventListener("pointermove", onPointerMove)
  renderer.domElement.addEventListener("pointerup", onPointerUp)
  renderer.domElement.addEventListener("pointercancel", cancelTap)

  // 화면을 넓히거나 좁혀 가까이 보는 대신 시야각을 바꾼다
  const onWheel = (event: WheelEvent) => {
    event.preventDefault()
    camera.fov = THREE.MathUtils.clamp(camera.fov + event.deltaY * 0.03, 35, 80)
    camera.updateProjectionMatrix()
    render()
  }
  renderer.domElement.addEventListener("wheel", onWheel, { passive: false })

  // 사진으로 넘기면 받던 GLB 도 끊어 데이터를 아낀다
  const manager = new THREE.LoadingManager()
  const draco = new DRACOLoader(manager).setDecoderPath(DRACO_DECODER_PATH)
  const loader = new GLTFLoader(manager)
    .setDRACOLoader(draco)
    .setMeshoptDecoder(MeshoptDecoder)

  let disposed = false
  loader.load(
    src,
    (gltf) => {
      if (disposed) {
        disposeModel(gltf.scene)
        draco.dispose()

        return
      }

      draco.dispose()
      scene.add(gltf.scene)
      const box = new THREE.Box3().setFromObject(gltf.scene)
      const center = box.getCenter(new THREE.Vector3())
      floorY = box.min.y
      placeCamera(new THREE.Vector3(center.x, floorY + EYE_HEIGHT, center.z))
      resize()
      onReady()
    },
    (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total)
    },
    () => {
      draco.dispose()

      if (!disposed) onError()
    }
  )

  return () => {
    disposed = true
    manager.abort()
    cancelAnimationFrame(moveFrame)
    observer.disconnect()
    controls.dispose()
    draco.dispose()
    renderer.domElement.removeEventListener("pointerdown", onPointerDown)
    renderer.domElement.removeEventListener("pointermove", onPointerMove)
    renderer.domElement.removeEventListener("pointerup", onPointerUp)
    renderer.domElement.removeEventListener("pointercancel", cancelTap)
    renderer.domElement.removeEventListener("wheel", onWheel)
    renderer.domElement.removeEventListener("webglcontextlost", onContextLost)
    disposeModel(scene)
    renderer.dispose()
    renderer.forceContextLoss()
    renderer.domElement.remove()
  }
}
