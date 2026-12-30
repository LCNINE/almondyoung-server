/** Synthetic CS visual check. No live service, credential, or mutation is used. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const admin = path.resolve(here, '../..');
const output = path.join(
  process.env.RUNNER_TEMP || os.tmpdir(),
  'admin-cs-visual'
);
const serverLog = path.join(output, 'next.log');
const port = 4800;
const base = `http://127.0.0.1:${port}`;
const lineId = '11111111-1111-4111-8111-111111111111';
const hiddenAddress = 'SYNTHETIC_ADDRESS_STRING_DO_NOT_SHOW';
const widths = [1024, 1366, 1440];

function knownShellIdWarning(message) {
  return (
    message.startsWith('A tree hydrated but some attributes') &&
    message.includes('radix-_R_') &&
    (message.includes('<HeaderSearch>') ||
      message.includes('<DropdownMenuTrigger'))
  );
}

const order = {
  id: 'so-mock-1',
  displayOrderNo: `1001${'X'.repeat(100)}`,
  channelOrderId: 'MOCK-1001',
  orderDate: '2026-12-09T00:00:00.000Z',
  salesChannel: { id: 'mock-channel', type: 'medusa', name: 'medusa' },
  status: 'confirmed',
  customerName: `모의고객${'긴이름'.repeat(30)}`,
  customerEmail: null,
  customerPhone: `010${'9'.repeat(90)}`,
  totalAmount: 1000,
  shippingFee: 0,
  shippingAddress: hiddenAddress,
  lines: [
    {
      id: lineId,
      productName: `모의 상품 ${'긴상품명'.repeat(30)}`,
      quantity: 1,
      variantId: null,
    },
  ],
  fulfillmentOrder: null,
  businessTimeline: [],
};

const permissions = {
  roles: [{ name: 'mock', displayName: '모의 역할' }],
  permissions: [
    'order.order.read',
    'order.order.edit',
    'order.order.cancel',
    'order.claim.write',
    'order.matching.write',
    'fulfillment.shipment.override_recipient',
    'cs.inquiry.read',
    'cs.inquiry.write',
  ],
  version: 'synthetic-1',
  landingPath: null,
};

function assertNoLocalEnv() {
  for (const name of [
    '.env',
    '.env.local',
    '.env.development',
    '.env.development.local',
  ]) {
    if (fs.existsSync(path.join(admin, name)))
      throw new Error(`local env file present: ${name}`);
  }
}

function serverEnvironment() {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: 'development',
    CI: 'true',
    NEXT_TELEMETRY_DISABLED: '1',
    NEXT_IGNORE_INCORRECT_LOCKFILE: '1',
    NEXT_FONT_GOOGLE_MOCKED_RESPONSES: path.join(here, 'font-mock.cjs'),
    NEXT_DIST_DIR: '.next-cs-visual',
    BYPASS_AUTH: 'true',
    ALMONDYOUNG_API_URL: 'http://core.invalid',
    USER_SERVICE_URL: 'http://user.invalid',
    WALLET_SERVICE_URL: 'http://wallet.invalid',
    MEMBERSHIP_SERVICE_URL: 'http://membership.invalid',
    OIDC_ISSUER_URL: 'http://user.invalid',
    OAUTH_ISSUER_URL: 'http://user.invalid',
    OIDC_AUTHORIZATION_URL: 'http://auth.invalid/oauth/authorize',
    OIDC_CLIENT_ID: 'synthetic-client',
    OIDC_CLIENT_SECRET: 'synthetic-not-a-secret',
    OIDC_REDIRECT_URI: `${base}/auth/callback`,
    OIDC_POST_LOGOUT_REDIRECT_URI: `${base}/`,
    OAUTH_JWKS_URL: 'http://user.invalid/.well-known/jwks.json',
  };
}

async function ready(server, errorState) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (errorState.current) throw errorState.current;
    if (server.exitCode !== null || server.signalCode !== null)
      throw new Error(
        `Next exited before ready: ${server.exitCode ?? server.signalCode}`
      );
    try {
      const response = await fetch(`${base}/favicon.ico`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (response.status === 200) return;
    } catch {
      // The port is not open yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error('Next did not serve the static favicon within 120 seconds');
}

async function stop(server) {
  if (!server?.pid) return;
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch {
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  try {
    process.kill(-server.pid, 'SIGKILL');
  } catch {
    // Process group already exited.
  }
}

async function capture(browser, width) {
  const granted = width !== 1440;
  const context = await browser.newContext({
    viewport: { width, height: 900 },
  });
  const page = await context.newPage();
  const unexpected = [];
  const consoleErrors = [];
  let forbiddenWrites = 0;
  const forbiddenWritePaths = [];
  const readOnlySearches = [];
  const readOnlyWorkViews = [];
  const readOnlyCaseCounts = [];

  try {
    page.on('pageerror', (error) =>
      consoleErrors.push(String(error).slice(0, 4000))
    );
    page.on('console', (message) => {
      if (message.type() === 'error')
        consoleErrors.push(message.text().slice(0, 4000));
    });
    page.on('requestfailed', (request) => {
      unexpected.push(`failed ${new URL(request.url()).pathname}`);
    });
    page.on('websocket', (socket) => {
      const url = new URL(socket.url());
      if (url.hostname !== '127.0.0.1' || url.port !== String(port))
        unexpected.push('external websocket');
    });

    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (
        url.origin === 'https://cdn.jsdelivr.net' &&
        url.pathname ===
          '/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css'
      ) {
        return route.fulfill({
          status: 200,
          contentType: 'text/css',
          body: '/* Synthetic local font fallback. */',
        });
      }
      if (url.origin !== base) {
        unexpected.push(`external ${url.origin}`);
        return route.abort();
      }
      if (
        url.pathname === '/__nextjs_original-stack-frames' &&
        request.method() === 'POST'
      ) {
        // Next dev overlay asks for local source frames after a hydration warning.
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: '{}',
        });
      }
      const readOnlySearch =
        request.method() === 'POST' &&
        url.pathname === '/api/proxy/api/sales-orders/search';
      const readOnlyWorkView =
        request.method() === 'POST' &&
        url.pathname === '/api/proxy/api/sales-orders/work-view';
      const readOnlyCaseCount =
        request.method() === 'POST' &&
        url.pathname === '/api/proxy/api/sales-orders/cs-case-counts';
      if (
        request.method() !== 'GET' &&
        !readOnlySearch &&
        !readOnlyWorkView &&
        !readOnlyCaseCount
      ) {
        forbiddenWrites += 1;
        forbiddenWritePaths.push(
          `${request.method()} ${url.pathname.slice(0, 160)}`
        );
        return route.abort();
      }
      if (!url.pathname.startsWith('/api/proxy/')) return route.continue();

      const json = (body) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(body),
        });
      switch (url.pathname) {
        case '/api/proxy/users/me/permissions':
          return json({
            success: true,
            data: {
              ...permissions,
              permissions: granted
                ? permissions.permissions
                : ['order.order.read'],
            },
          });
        case '/api/proxy/users/users/me':
          return json({
            success: true,
            data: { id: 'mock-user', username: '모의 담당자' },
          });
        case '/api/proxy/api/sales-orders/so-mock-1':
          return json(order);
        case '/api/proxy/api/sales-orders/so-mock-1/related':
          return json({
            items: [
              {
                salesOrderId: 'so-mock-2',
                displayOrderNo: 'MOCK-1002',
                channelOrderId: 'MOCK-1002',
                salesChannel: 'medusa',
                orderedAt: '2026-12-20T03:00:00.123456Z',
                totalAmount: 12000,
                phase: 'shipping',
                sameAddress: true,
                matchedBy: 'customer',
              },
              {
                salesOrderId: 'so-mock-3',
                displayOrderNo: null,
                channelOrderId:
                  'MOCK-LONG-CHANNEL-ORDER-NO-20261219-0000000001',
                salesChannel: 'naver',
                orderedAt: '2026-12-19T03:00:00.000000Z',
                totalAmount: null,
                phase: 'preparing',
                sameAddress: false,
                matchedBy: 'phone',
              },
            ],
            nextCursor: null,
            phoneMatchUnavailable: null,
          });
        case '/api/proxy/api/order-edits/so-mock-1/readiness':
          return json({
            salesOrderId: 'so-mock-1',
            checkedAt: '2026-12-22T00:00:00.000Z',
            actions: {
              cancel: {
                state: 'can_start',
                reasonCode: null,
                requiredPermissions: [],
              },
              recipient: {
                state: 'blocked',
                reasonCode: 'RECIPIENT_NO_BOX',
                requiredPermissions: [],
              },
              line_composition: {
                state: 'can_start',
                reasonCode: null,
                requiredPermissions: [],
              },
              send_extra: {
                state: 'blocked',
                reasonCode: 'SEND_EXTRA_NO_FULFILLMENT_ORDER',
                requiredPermissions: [],
              },
            },
            shipHold: [],
          });
        case '/api/proxy/api/sales-orders':
          return json({
            data: [order],
            total: 1,
            page: 1,
            limit: 20,
            totalPages: 1,
          });
        case '/api/proxy/api/sales-orders/search': {
          const body = request.postDataJSON();
          const expected =
            (body.keyword === 'MOCK-1001' &&
              body.keywordType === 'all' &&
              !body.secondaryKeyword) ||
            (body.keyword === 'SIMPLE-TRACK-1' &&
              body.keywordType === 'trackingNo' &&
              !body.secondaryKeyword) ||
            (body.keyword === 'MOCK-1001' &&
              body.keywordType === 'orderNo' &&
              body.secondaryKeyword === '모의 상품' &&
              body.secondaryKeywordType === 'product');
          if (!readOnlySearch || !expected || body.include !== 'work') {
            unexpected.push('invalid read-only order search');
          }
          readOnlySearches.push(
            body.secondaryKeywordType
              ? `${body.keywordType}+${body.secondaryKeywordType}`
              : body.keywordType
          );
          return json({
            data: [order],
            total: 1,
            page: 1,
            limit: 20,
            totalPages: 1,
            works: [
              {
                salesOrderId: 'so-mock-1',
                boxes: [
                  {
                    shipmentId: 'HIDDEN_BOX_ID_1',
                    status: 'shipped',
                    shippedAt: '2026-12-09T00:00:00.000Z',
                    waybill: {
                      trackingNo: 'MOCK-CURRENT-WAYBILL',
                      status: 'used',
                    },
                  },
                  {
                    shipmentId: 'HIDDEN_BOX_ID_2',
                    status: 'planned',
                    shippedAt: null,
                    waybill: null,
                  },
                ],
                uploadedWaybills: [
                  { id: 'upload-1', trackingNo: 'MOCK-UPLOADED-WAYBILL' },
                ],
                csRecords: [],
              },
            ],
          });
        }
        case '/api/proxy/api/sales-orders/cs-case-counts': {
          const body = request.postDataJSON();
          if (
            !readOnlyCaseCount ||
            JSON.stringify(body.salesOrderIds) !== '["so-mock-1"]'
          ) {
            unexpected.push('invalid read-only CS case counts');
          }
          readOnlyCaseCounts.push('so-mock-1');
          return json({ counts: { 'so-mock-1': 2 } });
        }
        case '/api/proxy/api/sales-orders/work-view': {
          const body = request.postDataJSON();
          // 같은 고객의 다른 주문 가운데 준비중인 것만 따로 읽는다
          if (JSON.stringify(body.salesOrderIds) === '["so-mock-3"]') {
            readOnlyWorkViews.push('so-mock-3');
            return json({
              orders: [
                {
                  salesOrderId: 'so-mock-3',
                  lines: [],
                  boxes: [],
                  csRecords: [],
                  uploadedWaybills: [
                    {
                      trackingNo: 'MOCK-RELATED-WAYBILL',
                      carrier: 'HANJIN',
                      trackingUrl: null,
                    },
                  ],
                },
              ],
            });
          }
          if (JSON.stringify(body.salesOrderIds) !== '["so-mock-1"]') {
            unexpected.push('invalid read-only work view');
          }
          readOnlyWorkViews.push('so-mock-1');
          return json({
            orders: [
              {
                salesOrderId: 'so-mock-1',
                boxes: [
                  {
                    shipmentId: 'HIDDEN_BOX_ID_1',
                    status: 'shipped',
                    otherOrders: true,
                    supplierBox: false,
                    shipHoldUntil: null,
                    lines: [
                      {
                        shipmentLineId: 'HIDDEN_BOX_LINE_ID_1',
                        qty: 1,
                        reservedQty: 0,
                        allocationTier: null,
                      },
                    ],
                    waybill: {
                      trackingNo: 'MOCK-CURRENT-WAYBILL',
                      carrier: 'HANJIN',
                      status: 'used',
                    },
                  },
                  {
                    shipmentId: 'HIDDEN_BOX_ID_2',
                    status: 'planned',
                    otherOrders: false,
                    supplierBox: false,
                    shipHoldUntil: null,
                    lines: [
                      {
                        shipmentLineId: 'HIDDEN_BOX_LINE_ID_2',
                        qty: 2,
                        reservedQty: 1,
                        allocationTier: null,
                      },
                    ],
                    waybill: {
                      trackingNo: 'MOCK-VOID-WAYBILL',
                      carrier: 'CJ',
                      status: 'voided',
                    },
                  },
                ],
                csRecords: [
                  {
                    key: 'HIDDEN_WORK_KEY',
                    type: 'consult',
                    done: true,
                    at: '2026-12-09T01:00:00.000Z',
                    actorId: 'HIDDEN_ACTOR_ID',
                    note: 'HIDDEN_WORK_NOTE',
                  },
                ],
              },
            ],
          });
        }
        case '/api/proxy/api/waybill-print-requests/latest':
          if (
            !granted ||
            url.searchParams.get('shipmentIds') !==
              'HIDDEN_BOX_ID_1,HIDDEN_BOX_ID_2'
          ) {
            unexpected.push('invalid print request read');
          }
          return json([
            {
              id: 'HIDDEN_PRINT_REQUEST_ID',
              shipmentId: 'HIDDEN_BOX_ID_1',
              trackingNo: 'MOCK-CURRENT-WAYBILL',
              requestedAt: '2026-12-09T01:00:00.000Z',
              attempts: 0,
              lastAttemptAt: null,
              outcome: null,
              closedAt: null,
            },
          ]);
        case '/api/proxy/api/sales-orders/stats':
          return json({
            todayCount: 0,
            outboundRequested: 0,
            directShip: 0,
            cannotShip: 0,
            partialOutbound: 0,
            waitingMatching: 0,
            outboundComplete: 0,
          });
        case '/api/proxy/api/cs-cases':
          return json([]);
        case '/api/proxy/api/cs-cases/search':
          return json({
            data: [
              {
                id: 'case-mock-1',
                status: 'open',
                subject: '모의 상담',
                contactReason: null,
                createdAt: '2026-12-09T01:00:00.000Z',
                createdBy: null,
                linkedOrders: [{ id: 'so-mock-1', orderNo: 'MOCK-1001' }],
              },
            ],
            total: 1,
            nextCursor: null,
            createdByOptions: [],
            orderLinksAvailable: true,
          });
        case '/api/proxy/api/cs-cases/case-mock-1':
          return json({
            id: 'case-mock-1',
            status: 'open',
            subject: '모의 상담',
            description: null,
            priority: 'normal',
            contactReason: null,
          });
        case '/api/proxy/api/order-contacts/orders/so-mock-1':
          return json({
            items: [
              {
                id: 'contact-mock-1',
                outcome: 'reached',
                authorId: 'mock-user',
                createdAt: '2026-12-09T02:00:00.000Z',
                followUpOn: null,
                body: '모의 연락 한 건',
              },
            ],
          });
        default:
          unexpected.push(`unmocked ${url.pathname}`);
          return route.fulfill({
            status: 404,
            contentType: 'application/json',
            body: '{}',
          });
      }
    });

    const permissionLoaded = page
      .waitForResponse(
        (response) => response.url().endsWith('/me/permissions'),
        { timeout: 60_000 }
      )
      .then(
        () => true,
        () => false
      );
    const response = await page.goto(
      `${base}/cs/management?orderId=so-mock-1&lineId=${lineId}`,
      {
        waitUntil: 'domcontentloaded',
        timeout: 120_000,
      }
    );
    if (response?.status() !== 200)
      throw new Error(`CS route returned ${response?.status()} at ${width}px`);
    if (!(await permissionLoaded))
      throw new Error(`permissions were not loaded at ${width}px`);

    const jump = page.getByRole('button', { name: '선택 상품으로 이동' });
    await jump.waitFor({ timeout: 60_000 });
    await page
      .getByRole('list', { name: '이 주문의 기록 목록' })
      .waitFor({ timeout: 30_000 });
    if (granted) {
      await page.getByText('모의 연락 한 건').waitFor({ timeout: 30_000 });
      await page
        .getByLabel('전체 CS 기록')
        .getByRole('link', { name: '모의 상담' })
        .waitFor({ timeout: 30_000 });
    }
    await jump.focus();
    await page.keyboard.press('Enter');
    const focusedRow = await page.evaluate(
      () =>
        document.activeElement ===
        document.getElementById('cs-selected-order-line')
    );
    let contactJumpFocused = true;
    if (width < 1280) {
      await page.getByRole('button', { name: '상담 기록으로 이동' }).click();
      contactJumpFocused = await page.evaluate(
        () => document.activeElement?.id === 'cs-contact'
      );
    }

    await page
      .getByRole('textbox', { name: '검색어', exact: true })
      .fill('MOCK-1001');
    await page
      .getByLabel('주문 찾기')
      .getByRole('button', { name: '찾기' })
      .click();
    await page.getByText('검색 결과 1건').waitFor({ timeout: 30_000 });
    await page
      .getByRole('combobox', { name: '찾을 기준' })
      .selectOption('trackingNo');
    await page
      .getByRole('textbox', { name: '검색어', exact: true })
      .fill('SIMPLE-TRACK-1');
    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().endsWith('/sales-orders/search') &&
          response.request().postDataJSON()?.keyword === 'SIMPLE-TRACK-1'
      ),
      page
        .getByLabel('주문 찾기')
        .getByRole('button', { name: '찾기' })
        .click(),
    ]);

    const searchLayout = await page.evaluate(() => {
      const form = document.querySelector('#cs-order-search form');
      const controls = [
        form?.querySelector('[name="keywordType"]'),
        form?.querySelector('[name="keyword"]'),
        form?.querySelector('button[type="submit"]'),
        ...Array.from(
          form?.querySelectorAll('button[type="button"]') ?? []
        ).filter((button) =>
          ['오늘', '어제', '일주일', '최근 30일', '기간 해제'].includes(
            button.textContent?.trim() ?? ''
          )
        ),
      ];
      const bottoms = controls.map((control) =>
        Math.round(control?.getBoundingClientRect().bottom ?? -1)
      );
      const firstResult = document.querySelector('#cs-order-search-results li');

      return {
        rows: new Set(bottoms).size,
        firstResultTop: firstResult?.getBoundingClientRect().top ?? null,
      };
    });
    if ((width >= 1366 && searchLayout.rows !== 1) || searchLayout.rows > 2)
      throw new Error(`CS search row wraps at ${width}px`);

    await page.getByRole('button', { name: '조건 더보기' }).click();
    const advancedBounds = await page.evaluate(() => {
      const panel = document.getElementById('cs-search-advanced');
      const checkbox = panel?.querySelector('input[name="secondaryEnabled"]');
      const panelRect = panel?.getBoundingClientRect();
      const checkRect = checkbox?.getBoundingClientRect();

      return {
        panelInside:
          Boolean(panelRect) &&
          panelRect.left >= 0 &&
          panelRect.right <= innerWidth,
        checkInside:
          Boolean(checkRect) &&
          checkRect.left >= 0 &&
          checkRect.right <= innerWidth,
      };
    });
    if (!advancedBounds.panelInside || !advancedBounds.checkInside)
      throw new Error(`CS advanced search is clipped at ${width}px`);

    await page.getByRole('checkbox', { name: '자세히 찾기' }).check();
    await page
      .getByRole('combobox', { name: '찾을 기준' })
      .selectOption('orderNo');
    await page
      .getByRole('combobox', { name: '추가 검색 기준' })
      .selectOption('product');
    await page.getByRole('textbox', { name: '추가 검색어' }).fill('모의 상품');
    await page
      .getByRole('textbox', { name: '검색어', exact: true })
      .fill('MOCK-1001');
    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().endsWith('/sales-orders/search') &&
          response.request().postDataJSON()?.secondaryKeyword === '모의 상품'
      ),
      page
        .getByLabel('주문 찾기')
        .getByRole('button', { name: '찾기' })
        .click(),
    ]);

    const returnButton = page.getByRole('button', {
      name: '검색 결과로 이동',
    });
    await returnButton.focus();
    await page.keyboard.press('Enter');
    const resultReturnFocused = await page.evaluate(
      () =>
        document.activeElement?.matches(
          '#cs-order-search-results a[aria-current="true"]'
        ) === true
    );
    const resultReturnVisible = await page
      .waitForFunction(() => {
        const selected = document.querySelector(
          '#cs-order-search-results a[aria-current="true"]'
        );
        const rect = selected?.getBoundingClientRect();
        return rect && rect.top < innerHeight && rect.bottom > 0;
      })
      .then(
        () => true,
        () => false
      );
    const searchStatePreserved = await page.evaluate(
      () =>
        document.querySelector('input[name="keyword"]')?.value ===
          'MOCK-1001' &&
        document.querySelector('input[name="secondaryKeyword"]')?.value ===
          '모의 상품' &&
        document.querySelector('input[name="secondaryEnabled"]')?.checked ===
          true
    );

    const metrics = await page.evaluate(
      ({ sentinel, granted }) => {
        const search = document.querySelector(
          '[aria-label="주문 검색과 결과"]'
        );
        const row = document.getElementById('cs-selected-order-line');
        const text = document.body.innerText;
        const overflowElements = Array.from(document.body.querySelectorAll('*'))
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            return rect.right > innerWidth + 1 && rect.width > 0;
          })
          .slice(0, 20)
          .map((element) => ({
            tag: element.tagName.toLowerCase(),
            id: element.id || null,
            right: Math.round(element.getBoundingClientRect().right),
            width: Math.round(element.getBoundingClientRect().width),
          }));
        return {
          overflow: document.documentElement.scrollWidth > innerWidth + 1,
          overflowElements,
          searchWidth: search?.getBoundingClientRect().width ?? null,
          secondaryVisible:
            document.querySelector('input[name="secondaryEnabled"]')
              ?.checked === true &&
            document.querySelector('input[name="secondaryKeyword"]') !== null,
          selectedRowPresent: row !== null,
          workRecordVisible:
            document
              .querySelector('[aria-label="이 주문의 기록 목록"]')
              ?.textContent?.includes('01.일반상담') === true,
          workInternalsHidden:
            !text.includes('HIDDEN_WORK_KEY') &&
            !text.includes('HIDDEN_ACTOR_ID') &&
            !text.includes('HIDDEN_WORK_NOTE'),
          relatedOrdersVisible:
            text.includes('회원이 같음 · 같은 배송지') &&
            text.includes('주문자 연락처가 같음') &&
            text.includes('셀메이트로 나감 · 송장 1건'),
          boxWaybillVisible:
            text.includes('상자별 송장') &&
            text.includes('MOCK-CURRENT-WAYBILL') &&
            text.includes('현재 송장 없음'),
          printRequestVisible: granted
            ? text.includes('아직 창고에서 누르지 않았어요') &&
              text.includes('요청 거두기')
            : text.includes('창고 출력 요청:') && !text.includes('요청 거두기'),
          boxWaybillInternalsHidden:
            !text.includes('HIDDEN_PRINT_REQUEST_ID') &&
            !text.includes('HIDDEN_BOX_ID_1') &&
            !text.includes('HIDDEN_BOX_ID_2') &&
            !text.includes('MOCK-VOID-WAYBILL'),
          searchWorkVisible:
            text.includes('상자 2 · 계획 확정') &&
            text.includes('MOCK-UPLOADED-WAYBILL') &&
            text.includes('발송일은 셀메이트에서 확인'),
          searchCaseCountVisible: granted
            ? text.includes('CS 2건')
            : text.includes('CS 건수 · 필요한 권한: CS 문의 조회'),
          addressHidden: !text.includes(sentinel),
          formatWarning: text.includes('배송지 형식 확인 필요'),
          caseFeedVisible:
            document.querySelector('[aria-label="전체 CS 기록"]') !== null,
          contactInputVisible:
            document.querySelector('input[aria-label="연락 내용"]') !== null,
          cancelPreviewVisible:
            document.querySelector('[aria-label="상품 취소 작업"] form') !==
            null,
          recipientPreviewVisible:
            document.querySelector(
              '[aria-label="받는 분·주소 변경 작업"] form'
            ) !== null,
          compositionPreviewVisible:
            document.querySelector('[aria-label="상품 바꾸기 작업"] form') !==
            null,
          sendExtraPreviewVisible:
            document.querySelector(
              '[aria-label="보낼 것 더하기 작업"] form'
            ) !== null,
        };
      },
      { sentinel: hiddenAddress, granted }
    );

    const shellWarnings = consoleErrors.filter(knownShellIdWarning);
    const blockingConsoleErrors = consoleErrors.filter(
      (message) => !knownShellIdWarning(message)
    );
    const result = {
      width,
      granted,
      focusedRow,
      contactJumpFocused,
      resultReturnFocused,
      resultReturnVisible,
      searchStatePreserved,
      searchLayout,
      advancedBounds,
      ...metrics,
      unexpected,
      knownShellWarnings: shellWarnings.length,
      consoleErrors: blockingConsoleErrors,
      forbiddenWrites,
      forbiddenWritePaths,
      readOnlySearches,
      readOnlyWorkViews,
      readOnlyCaseCounts,
    };
    fs.writeFileSync(
      path.join(output, `cs-${width}.json`),
      JSON.stringify(result, null, 2)
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: path.join(output, `cs-${width}.png`),
      fullPage: true,
    });
    console.log(JSON.stringify(result));

    if (
      !focusedRow ||
      !contactJumpFocused ||
      !resultReturnFocused ||
      !resultReturnVisible ||
      !searchStatePreserved ||
      metrics.overflow ||
      metrics.searchWidth === null ||
      !metrics.selectedRowPresent ||
      !metrics.secondaryVisible ||
      !metrics.workRecordVisible ||
      !metrics.workInternalsHidden ||
      !metrics.relatedOrdersVisible ||
      !metrics.boxWaybillVisible ||
      !metrics.printRequestVisible ||
      !metrics.boxWaybillInternalsHidden ||
      !metrics.searchWorkVisible ||
      !metrics.searchCaseCountVisible ||
      !metrics.addressHidden ||
      !metrics.formatWarning ||
      metrics.caseFeedVisible !== granted ||
      metrics.contactInputVisible !== granted ||
      metrics.cancelPreviewVisible !== granted ||
      metrics.recipientPreviewVisible !== granted ||
      metrics.compositionPreviewVisible !== granted ||
      metrics.sendExtraPreviewVisible !== granted ||
      unexpected.length > 0 ||
      blockingConsoleErrors.length > 0 ||
      forbiddenWrites > 0 ||
      readOnlySearches.join(',') !== 'all,trackingNo,orderNo+product' ||
      [...readOnlyWorkViews].sort().join(',') !== 'so-mock-1,so-mock-3' ||
      (granted && readOnlyCaseCounts.length === 0) ||
      (!granted && readOnlyCaseCounts.length > 0) ||
      page.url().includes('SIMPLE-TRACK-1') ||
      page.url().includes('MOCK-1001')
    ) {
      throw new Error(`synthetic CS visual check failed at ${width}px`);
    }
  } catch (error) {
    await page
      .screenshot({
        path: path.join(output, `cs-${width}-failure.png`),
        fullPage: true,
      })
      .catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

async function main() {
  assertNoLocalEnv();
  fs.mkdirSync(output, { recursive: true });
  const log = fs.createWriteStream(serverLog, { flags: 'w' });
  const server = spawn(
    process.execPath,
    [
      path.join(admin, 'node_modules/next/dist/bin/next'),
      'dev',
      '-p',
      String(port),
      '-H',
      '127.0.0.1',
    ],
    {
      cwd: admin,
      env: serverEnvironment(),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  server.stdout.pipe(log);
  server.stderr.pipe(log);
  const spawnError = { current: null };
  server.on('error', (error) => {
    spawnError.current = error;
  });

  let browser;
  try {
    await ready(server, spawnError);
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    });
    for (const width of widths) await capture(browser, width);
  } finally {
    await browser?.close();
    await stop(server);
    log.end();
  }
}

main().catch((error) => {
  console.error(String(error));
  if (fs.existsSync(serverLog)) {
    const tail = fs
      .readFileSync(serverLog, 'utf8')
      .split('\n')
      .slice(-30)
      .join('\n');
    console.error(`Next diagnostics (synthetic run):\n${tail}`);
  }
  process.exitCode = 1;
});
