import { validatePutawaySearch } from '../domains/inbound/putawaySearch';
import {
  createRootRouteWithContext,
  createRoute,
  redirect,
} from '@tanstack/react-router';
import type { Session } from '../core/auth/session';
import { requireAuth, requireAnon } from './guards';
import { RootLayout } from './routes/RootLayout';
import { LoginRoute } from './routes/LoginRoute';
import { AuthedLayout } from './routes/AuthedLayout';
import { ProfileHome } from './routes/ProfileHome';
import { DiagnosticsRoute } from './routes/DiagnosticsRoute';
import { InventoryLookupRoute } from './routes/InventoryLookupRoute';
import {
  ManufactureAdjustRoute,
  ManufactureSelectRoute,
} from './routes/ManufactureSelectRoute';
import { SettingsRoute } from './routes/SettingsRoute';
import { PlaceholderScreen } from '../core/design/PlaceholderScreen';
import { SkuDetailRoute } from './routes/SkuDetailRoute';
import { AdjustStockRoute } from './routes/AdjustStockRoute';
import { StocktakingRoute } from './routes/StocktakingRoute';
import { StocktakingSessionRoute } from './routes/StocktakingSessionRoute';
import { StocktakingVariancesRoute } from './routes/StocktakingVariancesRoute';
import { MovementRoute } from './routes/MovementRoute';
import { InboundHistoryRoute } from './routes/InboundHistoryRoute';
import { InboundRoute } from './routes/InboundRoute';
import { PurchaseOrderReceiveRoute } from './routes/PurchaseOrderReceiveRoute';
import { QuickInboundRoute } from './routes/QuickInboundRoute';
import { PutawayRoute } from './routes/PutawayRoute';
import { ReturnPutawayRoute } from './routes/ReturnPutawayRoute';
import { LocationLabelRoute } from './routes/LocationLabelRoute';
import { LocationsScreen } from '../station/locations/LocationsScreen';
import { OutboundBatchesRoute } from './routes/OutboundBatchesRoute';
import { BatchPickListRoute } from './routes/BatchPickListRoute';
import { OutboundRoute } from './routes/OutboundRoute';
import { SimpleOutboundRoute } from './routes/SimpleOutboundRoute';
import { WithdrawRoute } from './routes/WithdrawRoute';
import { CustomerReturnsRoute } from './routes/CustomerReturnsRoute';
import { InboundBoxesRoute } from './routes/InboundBoxesRoute';
import { CommandSheetScreen } from '../station/CommandSheetScreen';
import { ShipScreen } from '../ship/ShipScreen';
import { ReturnsPage } from '../returns/ReturnsPage';
import { PutawayPage } from '../stock/PutawayView';
import { StockLogPage } from '../stock/StockLogPage';
import { StockListPage } from '../stock/StockListPage';
import type { ShipmentByWaybill } from '../domains/outbound/types';

export interface RouterContext {
  session: Session;
}

// 큐 화면(`OutboundQueueScreen`)이 by-waybill 조회 결과를 `navigate({ state })`
// 로 단순출고 화면에 실어 보낸다 — 화면이 shipmentId 만으로 다시 조회할 별도
// API 가 없으므로, 이 라운드트립이 유일한 라인 소스다(딥링크/새로고침이면
// state 가 비어 화면이 재스캔을 안내한다).
declare module '@tanstack/history' {
  interface HistoryState {
    shipment?: ShipmentByWaybill;
    /** F2 배치 현황으로 돌아올 때 보던 배치 */
    batchId?: string;
  }
}

export const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: RootLayout,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  beforeLoad: ({ context }) => requireAnon(context.session),
  component: LoginRoute,
});

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: '_authed',
  beforeLoad: ({ context }) => requireAuth(context.session),
  component: AuthedLayout,
});

const indexRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/',
  component: ProfileHome,
});

const diagnosticsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/diagnostics',
  component: DiagnosticsRoute,
});

// --- 조회 ---
const inventoryRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/inventory',
  component: InventoryLookupRoute,
});
const manufactureSelectRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/inventory/manufacture',
  component: ManufactureSelectRoute,
});
const inventoryDetailRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/inventory/$sku',
  component: SkuDetailRoute,
});
const inventoryAdjustRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/inventory/$sku/adjust',
  component: AdjustStockRoute,
  validateSearch: (
    search: Record<string, unknown>
  ): { locationId?: string } => ({
    locationId:
      typeof search.locationId === 'string' ? search.locationId : undefined,
  }),
});
const manufactureAdjustRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/inventory/manufacture/$sku',
  component: ManufactureAdjustRoute,
});
const shipmentsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/shipments',
  component: () => (
    <PlaceholderScreen
      title="출고/송장 조회"
      note="후속 Phase에서 구현됩니다."
    />
  ),
});

// --- 작업 · 핸드헬드 ---
const stocktakingRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/stocktaking',
  component: StocktakingRoute,
});
const stocktakingSessionRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/stocktaking/$sessionId',
  component: StocktakingSessionRoute,
});
const stocktakingVariancesRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/stocktaking/$sessionId/variances',
  component: StocktakingVariancesRoute,
});
const movementRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/movement',
  component: MovementRoute,
});
const inboundRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/inbound',
  component: InboundRoute,
});
const inboundPurchaseOrderRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/inbound/purchase-orders/$poId',
  component: PurchaseOrderReceiveRoute,
});
const inboundHistoryRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/inbound/history',
  component: InboundHistoryRoute,
});
// 스테이션 선적 상자 입고 — 입고내역 링크가 shipmentId·boxId 로 바로 연다. 핸드헬드는 안내만 한다
const inboundBoxesRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/inbound/boxes',
  validateSearch: (
    search: Record<string, unknown>
  ): { shipmentId?: string; boxId?: string } => ({
    shipmentId:
      typeof search.shipmentId === 'string' ? search.shipmentId : undefined,
    boxId: typeof search.boxId === 'string' ? search.boxId : undefined,
  }),
  component: InboundBoxesRoute,
});
const inboundQuickRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/inbound/quick',
  component: QuickInboundRoute,
});
const pickingRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/picking',
  beforeLoad: () => {
    throw redirect({ to: '/outbound' });
  },
});
const putawayRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/putaway',
  validateSearch: validatePutawaySearch,
  component: PutawayRoute,
});
const returnPutawayRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/returns/putaway',
  component: ReturnPutawayRoute,
});
const locationsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/locations',
  component: LocationsScreen,
});
const locationLabelRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/putaway/location-labels',
  component: LocationLabelRoute,
});

// --- 작업 · 스테이션 ---
const packingRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/packing',
  beforeLoad: () => {
    throw redirect({ to: '/outbound' });
  },
});

// --- 작업 · 출고(피킹+패킹 통합) ---
const outboundRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/outbound',
  component: OutboundRoute,
});
// 스테이션 F2 배치 현황(스펙 §8). 핸드헬드는 지금 출고작업을 그린다
const outboundBatchesRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/outbound/batches',
  component: OutboundBatchesRoute,
});
// 배치 피킹 목록(위치 순서·상품·수량) — F2 에서 연다. A4 로 인쇄한다
const outboundBatchPickListRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/outbound/batches/$batchId/pick-list',
  component: BatchPickListRoute,
});
const outboundSimpleRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/outbound/simple/$shipmentId',
  component: SimpleOutboundRoute,
});
const shipRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/ship',
  component: () => <ShipScreen />,
});
const stockRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/stock',
  validateSearch: (search: Record<string, unknown>): { io?: 'in' | 'out' } => ({
    io: search.io === 'in' || search.io === 'out' ? search.io : undefined,
  }),
  component: function StockRoute() {
    const { io } = stockRoute.useSearch();

    return <StockListPage key={io ?? 'list'} initialIo={io} />;
  },
});
const stockLogRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/stock/log',
  component: () => <StockLogPage />,
});
const stockPutawayRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/stock/putaway',
  component: () => <PutawayPage />,
});
const returnsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/returns',
  component: () => <ReturnsPage />,
});
const outboundWithdrawRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/outbound/withdraw/$shipmentId',
  component: WithdrawRoute,
});

// 스테이션 F7 반품 — 고객 반품의 도착·검수(K8 PR7b). 핸드헬드는 안내만 한다
const customerReturnsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/customer-returns',
  component: CustomerReturnsRoute,
});

// --- 공통 유틸 ---
const settingsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/settings',
  component: SettingsRoute,
});
// 스테이션 명령 바코드 시트(설정에서 연다). 어느 탭에도 속하지 않는다.
const commandSheetRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: '/station/command-sheet',
  component: CommandSheetScreen,
});

export const routeTree = rootRoute.addChildren([
  loginRoute,
  authedRoute.addChildren([
    indexRoute,
    diagnosticsRoute,
    inventoryRoute,
    manufactureSelectRoute,
    manufactureAdjustRoute,
    inventoryDetailRoute,
    inventoryAdjustRoute,
    shipmentsRoute,
    stocktakingRoute,
    stocktakingSessionRoute,
    stocktakingVariancesRoute,
    movementRoute,
    inboundRoute,
    inboundPurchaseOrderRoute,
    inboundQuickRoute,
    inboundHistoryRoute,
    inboundBoxesRoute,
    pickingRoute,
    putawayRoute,
    locationLabelRoute,
    locationsRoute,
    returnPutawayRoute,
    packingRoute,
    outboundRoute,
    outboundBatchesRoute,
    outboundBatchPickListRoute,
    outboundSimpleRoute,
    outboundWithdrawRoute,
    shipRoute,
    stockRoute,
    stockLogRoute,
    stockPutawayRoute,
    returnsRoute,
    customerReturnsRoute,
    settingsRoute,
    commandSheetRoute,
  ]),
]);
