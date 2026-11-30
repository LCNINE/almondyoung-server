# 송장 윈도우 드라이버 인쇄 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** PC 설정에서 고르면 송장을 윈도우 프린터 드라이버로 찍는다.

**Architecture:** core 가 바코드까지 그린 1비트 BMP 를 쪽마다 만들고, 앱이 대상 접두어 `driver://` 를 보고 BMP 를 받아 Tauri 명령 `print_image` 로 넘긴다. Rust 가 GDI 로 1:1 로 찍는다. ZPL 경로와 출력 확인은 그대로다.

**Tech Stack:** NestJS, resvg, bwip-js(이미 있음) / React, vitest, Tauri 2, windows crate 0.61

**Spec:** `docs/superpowers/specs/2026-11-30-waybill-driver-print-design.md`

## Global Constraints

- `format` 이 빠지면 `zpl` 이고 지금과 같은 응답이다. 다른 값은 400.
- 8 dot/mm, BMP 1비트, XPelsPerMeter 8000. dpi 허용 차 5, 종이 부족 허용 16 dot.
- 저장 값: `spooler://이름`·`tcp://주소` 는 그대로, 드라이버는 `driver://이름`. 라벨 칸은 바꾸지 않는다.
- 새 npm·cargo 의존성 없음(windows crate 기능 플래그만 추가). DB 변경 없음.
- 주석에 이슈 번호와 특수 인용부호를 쓰지 않는다. 주석은 흐름 설명 한 줄까지만.
- jest·vitest 는 `--maxWorkers=2`. 서버를 띄우지 않는다.
- 커밋은 사용자가 지시할 때만. 공동저자 줄을 넣지 않는다.

## Review Focus

1. 새 앱 + 옛 core: BMP 를 요청했는데 `format: zpl` 이 온다 → 인쇄도 출력 확인도 하지 않고 배치를 멈춘다 (Task 4).
2. 드라이버를 고른 PC 에서 이름만 고쳐 저장 → 방식이 ZPL 로 돌아가지 않는다 (Task 4).
3. 2쪽 송장: 둘째 쪽에는 바코드가 없다 → 두 쪽 모두 한 작업으로 나간다 (Task 1, 4).
4. 잘린 BMP(길이 부족, 24비트) → 범위 밖 메모리를 읽지 않고 거절한다 (Task 3).
5. 해상도·용지 거절을 프린터 전원 문제로 안내하지 않는다 (Task 4).

---

### Task 1: core 송장 그림

**Files:**
- Create: `apps/core/src/platform/label/barcode-bars.ts`, `apps/core/src/platform/label/bmp-encoder.ts`
- Modify: `apps/core/src/platform/label/label-document.ts`
- Test: `barcode-bars.spec.ts`, `bmp-encoder.spec.ts`, `label-document.spec.ts` (같은 폴더)

**Interfaces:**
- Consumes: `MonoBitmap`, `setBit`, `getBit`, `mmToDots`, `barcodeWidthMm`, `rotateClockwise`
- Produces:
  - `barWidths(b: BarcodePlacement): number[]` (dot, 검정부터 번갈아)
  - `drawBarcode(bitmap: MonoBitmap, b: BarcodePlacement): void`
  - `encodeBmp(bitmap: MonoBitmap): Buffer`
  - `encodeLabelImages(pages: readonly LabelSpec[], rasterizer: SvgRasterizer): string` (base64 BMP, 줄바꿈으로 이음)

- [ ] **Step 1: 실패하는 테스트**
  - `barWidths({kind:'ITF', data:'12', moduleDots:3, wideRatio:2.5, ...})` = `[3,3,3,3, 8,3,3,8,3,3,3,3,8,8, 8,3,3]` (시작 NNNN, 1=WNNNW 막대·2=NWNNW 공백, 끝 WNN)
  - ITF 12자리 폭 합 = `barcodeWidthMm(b) * 8`. `CODE128_OPTIMAL` `11198120000` 폭 합 = `planCode128(...).modules * moduleDots`. `CODE128` `150` 모듈 2 의 폭 합 = 136
  - ITF 홀수 자리, 빈 CODE128, 라벨 밖 좌표는 던진다(ZPL 인코더와 같은 조건)
  - `drawBarcode` 뒤 막대 자리의 비트가 `y..y+h-1` 에서만 켜지고 첫 막대는 `mmToDots(xMm)` 에서 시작한다
  - `encodeBmp`: `BM`, 픽셀 시작 62, 너비·높이, 1비트, ppm 8000, 전체 길이 = `62 + ceil(w/32)*4*h`, 첫 행이 파일의 마지막 행, 폭이 바이트 경계가 아닐 때(예: 10) 남는 비트가 0
  - `encodeLabelImages`: 2쪽이면 줄 2개, rotation 270 이면 100×123mm 방향(너비 800·높이 984)이고 90 의 180도 회전과 같다, 쪽이 없으면 던진다
- [ ] **Step 2:** `npx jest --maxWorkers=2 apps/core/src/platform/label` → 새 테스트만 실패
- [ ] **Step 3:** 구현. CODE128 두 종류는 `bwipjs.raw('code128', data, {})[0].sbs` × moduleDots, 모듈 합이 `planCode128` 과 다르면 던진다(OPTIMAL 만). ITF 자리표는 `['NNWWN','WNNNW','NWNNW','WWNNN','NNWNW','WNWNN','NWWNN','NNNWW','WNNWN','NWNWN']`
- [ ] **Step 4:** 같은 명령 → 전부 통과
- [ ] **Step 5:** 로컬 확인: FS 견본 BMP 를 만들어 macOS Vision 으로 두 바코드(452716978431, 150)를 읽는다. 시제품 zip 의 `label-1-p1.bmp` 와 픽셀이 같은지 비교한다

### Task 2: core 응답에 format

**Files:**
- Modify: `waybill-label.controller.ts`, `waybill-label.service.ts`, `waybill-label.manager.ts`, `dto/waybill.dto.ts` (`apps/core/src/modules/fulfillment/waybill/`)
- Test: `waybill-label.controller.spec.ts`, `waybill-label.manager.spec.ts`

**Interfaces:**
- Consumes: `encodeLabelImages`
- Produces: `type WaybillLabelFormat = 'zpl' | 'bmp'`, `render(shipmentId, format: WaybillLabelFormat = 'zpl', tx?)`, `renderLabel(shipmentId, format?, tx?)`, 컨트롤러 `label(shipmentId, query: WaybillLabelQueryDto)` (`@IsOptional() @IsIn(['zpl','bmp']) format?`)

- [ ] **Step 1: 실패하는 테스트**
  - 컨트롤러: `format` 없이 → `renderLabel('s1', 'zpl')`, `{format:'bmp'}` → `renderLabel('s1','bmp')`. DTO 를 `validate` 하면 `pdf` 는 오류
  - 매니저: `render('s1','bmp')` 의 `format` 이 `bmp`, `data` 첫 줄을 풀면 `BM` 으로 시작, `fingerprint`·`revision`·`pages` 가 `render('s1')` 과 같다. FS 품목 5줄이면 줄 2개
  - 기존 ZPL 테스트는 고치지 않고 통과한다
- [ ] **Step 2:** `npx jest --maxWorkers=2 apps/core/src/modules/fulfillment/waybill/waybill-label` → 새 테스트 실패
- [ ] **Step 3:** 구현. 응답 DTO `format` 은 `enum: ['zpl','bmp']`, `data` 설명에 두 형식을 적는다
- [ ] **Step 4:** 같은 명령 통과, `npx jest --maxWorkers=2 scripts/security` 통과, `npm run type-check` 에러 0

### Task 3: 네이티브 print_image

**Files:**
- Create: `native/warehouse-app/src-tauri/src/printing/bmp.rs`, `printing/win_gdi.rs`
- Modify: `printing/mod.rs`, `src/lib.rs`, `Cargo.toml` (windows 기능 `Win32_Storage_Xps` 등 컴파일에 필요한 것만)
- Test: `bmp.rs`, `mod.rs` 안 `#[cfg(test)]`

**Interfaces:**
- Produces: 명령 `print_image(target: String, pages: Vec<Vec<u8>>) -> Result<(), String>`, `bmp::Bmp<'a> { width: i32, height: i32, dpi: i32, info: &'a [u8], bits: &'a [u8] }`, `bmp::parse(&[u8]) -> Result<Bmp<'_>, String>`
- 오류 원문(앱이 문구로 바꾼다): `bad label image: …`, `printer resolution mismatch: printer {x}dpi, label {y}dpi`, `printer paper too small: {w}x{h}, label {w}x{h}`, `cannot open printer '{name}': …`, `StartDoc failed: …`, `StartPage failed: …`, `StretchDIBits failed: …`, `EndPage failed: …`, `EndDoc failed: …`

- [ ] **Step 1: 실패하는 테스트** (`bmp.rs`)
  - 2×1 정상 BMP: 크기, dpi 203, `bits` 길이 4
  - `BM` 아님, 24비트, 압축 1, 높이 0·음수, 픽셀 길이 부족, 머리말 중간에서 끝남, 너비가 커서 곱셈이 넘치는 값 → 전부 `Err`, 패닉 없음
  - `mod.rs`: `print_image` 가 빈 pages 와 `driver://` 빈 이름, `spooler://` 대상을 거절
- [ ] **Step 2:** 도커 `rust:slim` 에서 `rustc --test printing/bmp.rs` 실행 → 실패
- [ ] **Step 3:** 구현. `win_gdi::print(name, &[Bmp])` 순서는 스펙의 네이티브 절 1~5. 모든 쪽을 먼저 parse 하고 쪽 크기가 서로 다르면 거절한다. DEVMODE 는 `DocumentPropertiesW` 로 받아 `dmPaperSize=256(사용자 지정)`, `dmPaperWidth/Length`(0.1mm), `dmOrientation=1` 을 넣고 다시 `DocumentPropertiesW(IN|OUT)` 로 합친다. DC 와 프린터 핸들은 Drop 으로 닫는다. 문서 이름 `almondwms-label`
- [ ] **Step 4:** 도커에서 bmp 테스트 통과, 최소 크레이트로 `cargo check --target x86_64-pc-windows-gnu` 통과(win_gdi.rs + bmp.rs + windows 0.61). 전체 컴파일은 PR 의 windows 워크플로

### Task 4: 앱 설정과 인쇄

**Files:**
- Modify: `labelPrinter.ts`, `PrinterSettings.tsx`, `DiagnosticsScreen.tsx`, `waybillLabel.ts`, `ReprintLabelButton.tsx`, `BatchLabelPrintButton.tsx`, `batchJoin.ts`, `printWaybill.ts`
- Create: `native/warehouse-app/src/core/hardware/print/testImage.ts`
- Test: 각 파일의 기존 테스트

**Interfaces:**
- Consumes: `GET …/waybill/label?format=bmp`, 명령 `print_image`
- Produces:
  - `type PrintMode = 'zpl' | 'driver'`, `printModeOf(target: string | null): PrintMode`, `writePrinter(prefs, slot, name, mode: PrintMode = 'zpl')` (`tcp://` 는 mode 와 무관하게 그대로 저장)
  - `fetchWaybillLabel(api, shipmentId, target: string)`: driver 면 `?format=bmp`, 아니면 지금 경로 그대로
  - `class LabelFormatError extends PrinterError`
  - `driverRefusalText(detail: string): string | null`
  - `testLabelFor(slot: PrinterSlot, target: string): string`, `renderTestImage(): string` (base64 BMP, 800×984, 테두리와 바코드)

- [ ] **Step 1: 실패하는 테스트**
  - 저장: `writePrinter(prefs,'waybill','XP','driver')` → `driver://XP`, `printerNameOf` → `XP`, `printModeOf` 세 접두어, 붙여 넣은 `driver://XP` 접두어가 겹치지 않음
  - `printRaw('driver://XP', base64 두 줄)` → `invoke('print_image', {target, pages:[[…],[…]]})`, 실패는 `PrinterError` 와 상태바 실패로 남음. `spooler://` 는 지금과 같은 `print_raw`
  - `fetchWaybillLabel` 경로 두 가지
  - `printOneLabel`: driver 대상 + `zpl` 응답, spooler 대상 + `bmp` 응답 → `LabelFormatError`, print 와 confirm 0회. spooler 대상 + `tspl` 은 지금처럼 찍음
  - `runBatchLabelPrint`: 첫 건 형식 불일치 → `printerError` 있고 나머지 `notAttempted`
  - `labelErrorMessage`: 해상도·용지·형식 불일치 세 문구(스펙 표 그대로), 그 밖의 `PrinterError` 는 지금 문구
  - 설정 화면: 송장 칸에만 `인쇄 방식` 선택이 있음, 저장된 driver 를 열고 이름만 고쳐 저장하면 `driver://` 유지, `tcp://` + 드라이버는 저장하지 않고 `네트워크 주소는 지금 방식(ZPL)으로만 쓸 수 있어요.`
  - 테스트 인쇄·진단: driver 대상이면 보낸 데이터를 풀었을 때 `BM`, 너비 800·높이 984
- [ ] **Step 2:** `npx vitest run --maxWorkers=2 <바뀐 테스트 파일>` → 새 테스트 실패
- [ ] **Step 3:** 구현
- [ ] **Step 4:** 같은 명령 통과, `npx tsc -b` 에러 0, `src/domains/outbound src/domains/inbound src/station src/core/hardware/print src/profiles` 범위 통과

### Task 5: 마무리

- [ ] 전체 리뷰, `npm run type-check` 0, 바뀐 범위 테스트 통과
- [ ] 사용자에게 변경을 보이고 커밋·PR(`#1639` 연결) 지시를 받는다
- [ ] 머지 뒤 지시를 받아 Core 배포 → 웨어하우스앱 live 빌드와 `release-live.sh`
- [ ] 창고 확인: 1쪽·2쪽, 바코드 스캔, 배치 10장, 방식 되돌리기. 결과를 #1639 에 적는다
