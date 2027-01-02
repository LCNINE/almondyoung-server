/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// 관리자 웹과 같은 권한 목록 원본을 쓴다. 이 폴더는 밖을 import 하지 않는다.
const permissionCatalog = fileURLToPath(
  new URL('../../libs/authorization/src/permissions', import.meta.url)
);
// 라벨 건너뜀 사유·문구는 Core·관리자 웹과 같은 원본을 쓴다(이 파일 하나만 — 패키지의 다른 파일은 가져오지 않는다).
const labelContract = fileURLToPath(
  new URL('../../packages/domain-types/inventory-label.ts', import.meta.url)
);
// 입출고 기록 사유 문구도 관리자 웹과 같은 원본을 쓴다.
const stockEventReason = fileURLToPath(
  new URL('../../packages/domain-types/stock-event-reason.ts', import.meta.url)
);

// Fixed port + no clearScreen so the Tauri CLI can attach later (on the dev box).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@permission-catalog': `${permissionCatalog}/index.ts`,
      '@packages/domain-types/inventory-label': labelContract,
      '@packages/domain-types/stock-event-reason': stockEventReason,
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    fs: { allow: ['.', permissionCatalog, labelContract, stockEventReason] },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.ts'],
  },
});
