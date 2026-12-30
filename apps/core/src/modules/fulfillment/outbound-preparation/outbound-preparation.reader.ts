import { Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { and, asc, count, desc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { DbTx, salesChannelEnum, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { ConsolidationBoardReader } from '../services/consolidation-board.reader';
import {
  loadShipmentLines,
  loadSplitShares,
  OptionLine,
  uniqueInOrder,
} from '../services/consolidation-shipment-reads';
import { isRecipientComplete, recipientNameOf } from '../services/recipient-completeness';
import {
  classifyPreparation,
  isSingleItem,
  PREPARATION_BUCKETS,
  PreparationFacts,
} from './outbound-preparation-classify';
import { loadNotOursShipmentIds } from '../services/sellmate-handed-over-shipments';
import { waybillFailure } from '../waybill/waybill-failure-text';
import { loadShortPickReturns } from './short-pick-returns';
import { batchExitReasonOf, loadNeedsNewWaybill, loadReturnedWorkItems } from './batch-returns';
import { loadRecallReturns } from './recall-returns';
import { OUR_HOLDER_KEY, preparationOwnerOf } from './preparation-owner';
import {
  emptyPreparationTally,
  isRowBucket,
  matchPreparationFilter,
  PreparationBoxFacts,
  PreparationRow,
  PreparationTally,
  tallyPreparationBox,
} from './preparation-filter';
import { matchPreparationKeyword } from './preparation-keyword';
import { loadApartShipments } from './apart-shipments';
import { kstDateOf } from '../../inventory/replenishment/demand/calendar';
import { loadNeedsInfoLines, loadUntrustedLineSkus, needsInfoIssues, needsInfoReasonText } from './needs-info';
import { loadWaitingQuantities, loadWarehouseStock, readPipelineScope, shortageStockOf } from './shortage-stock';
import { InboundPipelineReader } from '../../inventory/stock-projection/services/inbound-pipeline.reader';
import { combinedTierOf } from '../allocation-tier/combined-tier';
import { loadStockGiven } from '../allocation-tier/stock-given';
import { loadHoldDetails } from '../stock-hold/held-shipments';
import { readSkuImageFileIds } from '../../inventory/sku-catalog/services/sku-image-files';
import {
  OutboundPreparationCountsDto,
  OutboundPreparationPage,
  OutboundPreparationSummaryDto,
  PreparationBucketDto,
  PreparationHolderDto,
  PreparationMergeGroupDto,
} from '../dto/outbound-preparation.dto';
import type { ConsolidationBoardGroupDto } from '../dto/consolidation.dto';

type PreparationLineQuantity = PreparationFacts['lines'][number] & { name: string; skuId: string };

// 상자에 든 주문 중 가장 이른 주문일
// 묶음정리 보드의 묶음을 출고 준비 상자에 싣는다. 송장·배치·출고 준비가 걸린 상자가 막는 까닭이다
function mergeGroupOf(
  shipmentId: string,
  group: ConsolidationBoardGroupDto | undefined,
): PreparationMergeGroupDto | undefined {
  if (!group) {
    return undefined;
  }

  const blockers = group.shipments.flatMap((peer) => {
    const reason = peer.waybillTrackingNo
      ? 'waybill'
      : peer.batchId
        ? 'batch'
        : peer.status !== 'draft'
          ? 'started'
          : null;

    return reason ? [{ orderNos: peer.salesOrderNos, reason } as const] : [];
  });

  return {
    shipmentId,
    key: group.key,
    recipientName: group.recipientSnapshot.recipientName ?? null,
    phone: group.recipientSnapshot.phone ?? null,
    roadAddress: group.recipientSnapshot.roadAddress ?? null,
    shipmentCount: group.shipments.length,
    memoDiffers: group.memoDiffers,
    canMergeNow: group.canMergeNow,
    blockers,
  };
}

function earliestOrderDates(lines: readonly OptionLine[]): Map<string, Date> {
  const earliest = new Map<string, Date>();

  for (const line of lines) {
    const at = line.salesOrderCreatedAt;
    const current = earliest.get(line.shipmentId);

    if (at && (!current || at < current)) {
      earliest.set(line.shipmentId, at);
    }
  }

  return earliest;
}

// 주문일이 없는 상자는 뒤로
function compareOrderedAt(a: Date | undefined, b: Date | undefined): number {
  if (a && b) return a.getTime() - b.getTime();
  if (a) return -1;
  if (b) return 1;
  return 0;
}

type TallyFields = Pick<
  OutboundPreparationSummaryDto,
  'beforeRangeCount' | 'kindCounts' | 'channelCounts' | 'dateCounts'
>;

function tallyFields(tally: PreparationTally): TallyFields {
  return {
    beforeRangeCount: tally.beforeRange,
    kindCounts: { ...tally.kinds },
    // 판매처 정의 순서로
    channelCounts: salesChannelEnum.enumValues.flatMap((channel) => {
      const counts = tally.channels.get(channel);

      return counts ? [{ channel, ...counts }] : [];
    }),
    dateCounts: [...tally.dates.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, count]) => ({ date, count })),
  };
}

// 분류마다 한 번에 돌려주는 상자 수. 나머지는 화면이 `bucket`·`offset` 으로 더 부른다.
const BUCKET_PAGE_SIZE = 200;

interface OrderIdSink {
  row: PreparationRow;
  // 줄에서 고른 상자만. 없으면 줄 전체
  shipmentIds?: ReadonlySet<string>;
  ids: Set<string>;
}

@Injectable()
export class OutboundPreparationReader {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
    private readonly consolidationBoard: ConsolidationBoardReader,
    private readonly inboundPipeline: InboundPipelineReader,
  ) {}

  summarize(warehouseId: string, page?: OutboundPreparationPage, tx?: DbTx): Promise<OutboundPreparationSummaryDto> {
    return this.collect(warehouseId, page, false, tx);
  }

  // 분류는 내역과 같은 판정으로 하고, 상자 목록(받는 분 포함)은 싣지 않는다
  async countBuckets(warehouseId: string, tx?: DbTx): Promise<OutboundPreparationCountsDto> {
    const summary = await this.collect(warehouseId, undefined, true, tx);

    return {
      warehouseId,
      buckets: summary.buckets.map(({ bucket, count }) => ({ bucket, count })),
    };
  }

  // 송장 출력 표 한 줄(또는 그 줄에서 고른 상자)에 든 판매 주문 id. 내역과 같은 판정이고 쪽 나누기 없이 전부,
  // 내역에 나오는 순서대로다
  async salesOrderIdsOf(
    warehouseId: string,
    row: PreparationRow,
    search: Omit<OutboundPreparationPage, 'bucket' | 'offset'>,
    tx?: DbTx,
    shipmentIds?: readonly string[],
  ): Promise<string[]> {
    const sink: OrderIdSink = {
      row,
      shipmentIds: shipmentIds && new Set(shipmentIds.map((id) => id.toLowerCase())),
      ids: new Set(),
    };

    await this.collect(warehouseId, search, true, tx, sink);

    return [...sink.ids];
  }

  private async collect(
    warehouseId: string,
    page: OutboundPreparationPage | undefined,
    countsOnly: boolean,
    tx?: DbTx,
    orderIds?: OrderIdSink,
  ): Promise<OutboundPreparationSummaryDto> {
    const keywordScope = page?.search && {
      keywordScope: page.search.searchesRecipient ? ('full' as const) : ('order_no' as const),
    };

    return this.dbService.run(async (trx) => {
      const buckets: PreparationBucketDto[] = PREPARATION_BUCKETS.map((bucket) => ({
        bucket,
        count: 0,
        singleCount: 0,
        multiCount: 0,
        shortPickCount: 0,
        batchReturnCount: 0,
        recallReturnCount: 0,
        shipments: [],
      }));
      const holders = new Map<string, PreparationHolderDto>();
      const holderFilter = page?.holders?.length ? new Set(page.holders) : null;
      const tally = emptyPreparationTally();
      const [backlog] = await trx
        .select({ count: count() })
        .from(wmsTables.fulfillmentOrderCreationBacklogs)
        .where(eq(wmsTables.fulfillmentOrderCreationBacklogs.status, 'awaiting_matching'));
      const candidates = await trx
        .select({
          id: wmsTables.shipments.id,
          status: wmsTables.shipments.status,
          recipientSnapshot: wmsTables.shipments.recipientSnapshot,
          manifestVersion: wmsTables.shipments.manifestVersion,
        })
        .from(wmsTables.shipments)
        .where(
          and(
            eq(wmsTables.shipments.warehouseId, warehouseId),
            isNull(wmsTables.shipments.supplierId),
            inArray(wmsTables.shipments.status, ['draft', 'planned']),
          ),
        )
        .orderBy(asc(wmsTables.shipments.createdAt), asc(wmsTables.shipments.id));
      // 드레인 중 셀메이트가 내보내는 주문의 상자는 앱 출고 대상이 아니다(#1412)
      const sellmate = await loadNotOursShipmentIds(
        trx,
        candidates.map((shipment) => shipment.id),
      );
      const kept = candidates.filter((shipment) => !sellmate.has(shipment.id));
      const ids = kept.map((shipment) => shipment.id);
      const holds = await loadHoldDetails(trx, ids);
      const returned = await loadReturnedWorkItems(trx, ids);
      const shortPicks = await loadShortPickReturns(trx, returned);
      const recalls = await loadRecallReturns(trx, ids);
      const newWaybills = await loadNeedsNewWaybill(trx, [...returned.keys(), ...recalls.keys()]);
      if (ids.length === 0) {
        return {
          warehouseId,
          buckets,
          awaitingMatchingCount: backlog.count,
          holders: [],
          ...tallyFields(tally),
          ...keywordScope,
        };
      }

      const lines = await loadShipmentLines(trx, ids);
      const orderedAt = earliestOrderDates(lines);
      const apart = await loadApartShipments(trx, ids);

      // 별도인쇄건은 원래 주문일이 아니라 보낼 것을 더한 날로 거르고 줄 세운다
      for (const [shipmentId, { addedAt }] of apart) {
        orderedAt.set(shipmentId, addedAt);
      }

      // 분류마다 결품으로 돌아온 상자, 배치에서 빠져 돌아온 상자, 출고를 되돌린 상자 순으로 앞에 모으고, 그 안에서는 순위가 우선인 항목이 든 상자, 오래된 주문 순 —
      // 쪽 나누기 전에 정렬해야 다음 쪽에 묻히지 않는다. 주문일이 없거나 같으면 상자를 만든 순서 그대로다
      const rank = (id: string) => (shortPicks.has(id) ? 0 : returned.has(id) ? 1 : recalls.has(id) ? 2 : 3);
      const priority = new Set(
        lines.filter((line) => line.allocationTier === 'priority').map((line) => line.shipmentId),
      );
      const shipments = [...kept].sort(
        (a, b) =>
          rank(a.id) - rank(b.id) ||
          Number(priority.has(b.id)) - Number(priority.has(a.id)) ||
          compareOrderedAt(orderedAt.get(a.id), orderedAt.get(b.id)),
      );
      const quantitiesByShipment = await this.lineQuantities(ids, trx);
      const splits = await loadSplitShares(trx, ids);
      const workItems = await trx
        .select({ shipmentId: wmsTables.outboundBatchWorkItems.shipmentId })
        .from(wmsTables.outboundBatchWorkItems)
        .where(
          and(
            inArray(wmsTables.outboundBatchWorkItems.shipmentId, ids),
            notInArray(wmsTables.outboundBatchWorkItems.status, ['excluded', 'completed']),
          ),
        );
      const untrustedIds = await loadUntrustedLineSkus(trx, ids);
      const board = await this.consolidationBoard.findBoard(warehouseId, trx);
      const groupByShipment = new Map(
        board.groups.flatMap((group) =>
          group.shipments.map((shipment) => [shipment.shipmentId, group] satisfies [string, typeof group]),
        ),
      );
      const activeIds = new Set(workItems.map((item) => item.shipmentId));
      const needsInfoTargets: { id: string; recipientSnapshot: unknown; manifestVersion: number }[] = [];
      const linesByShipment = new Map<string, OptionLine[]>();

      for (const line of lines) {
        const shipmentLines = linesByShipment.get(line.shipmentId) ?? [];

        shipmentLines.push(line);
        linesByShipment.set(line.shipmentId, shipmentLines);
      }

      for (const shipment of shipments) {
        if (shipment.status !== 'draft' && shipment.status !== 'planned') {
          continue;
        }

        const shipmentLines = linesByShipment.get(shipment.id) ?? [];
        const quantities = quantitiesByShipment.get(shipment.id) ?? [];
        const profileIds = shipmentLines.map((line) => line.skuProfileId);
        const bucketName = classifyPreparation({
          status: shipment.status,
          hasActiveWorkItem: activeIds.has(shipment.id),
          held: holds.has(shipment.id),
          lines: quantities,
          profileIds,
          recipientComplete: isRecipientComplete(shipment.recipientSnapshot),
          externalLinesTrusted: !untrustedIds.has(shipment.id),
          consolidationPeerLines: (groupByShipment.get(shipment.id)?.shipments ?? [])
            .filter(
              (peer) => peer.shipmentId !== shipment.id && peer.status === 'draft' && !activeIds.has(peer.shipmentId),
            )
            .map((peer) => quantitiesByShipment.get(peer.shipmentId) ?? []),
        });
        const bucket = buckets.find((entry) => entry.bucket === bucketName);

        if (!bucket) {
          continue;
        }

        const owner = preparationOwnerOf(shipmentLines);
        const holder = holders.get(owner.key) ?? { key: owner.key, name: owner.name, count: 0 };

        holder.count++;
        holders.set(owner.key, holder);

        if (holderFilter && !holderFilter.has(owner.key)) {
          continue;
        }

        // 찾는 상자가 어느 분류에 있는지 보이게 확인이 필요한 상자에도 건다
        if (
          page?.search &&
          !matchPreparationKeyword(page.search, {
            orders: shipmentLines,
            recipientName: recipientNameOf(shipment.recipientSnapshot),
          })
        ) {
          continue;
        }

        const boxOrderedAt = orderedAt.get(shipment.id);
        const apartReasons = apart.get(shipment.id)?.reasons ?? [];
        const facts: PreparationBoxFacts = {
          bucket: bucket.bucket,
          orderedOn: boxOrderedAt ? kstDateOf(boxOrderedAt) : null,
          channels: uniqueInOrder(shipmentLines.flatMap((line) => line.salesChannel ?? [])),
          kind: apartReasons.length > 0 ? 'apart' : 'general',
        };
        const match = matchPreparationFilter(page ?? {}, facts);

        tallyPreparationBox(tally, page ?? {}, facts, match);

        if (match !== 'shown') {
          continue;
        }

        const single = isSingleItem(quantities);
        const shortPick = shortPicks.get(shipment.id) ?? null;
        const exit = returned.get(shipment.id);
        const recall = recalls.get(shipment.id);

        bucket.count++;
        bucket.singleCount += single ? 1 : 0;
        bucket.multiCount += single ? 0 : 1;
        bucket.shortPickCount += shortPick ? 1 : 0;
        bucket.batchReturnCount += exit && !shortPick ? 1 : 0;
        bucket.recallReturnCount += recall && !exit ? 1 : 0;

        if (
          orderIds &&
          isRowBucket(orderIds.row, bucket.bucket) &&
          (!orderIds.shipmentIds || orderIds.shipmentIds.has(shipment.id))
        ) {
          for (const line of shipmentLines) {
            if (line.salesOrderId) {
              orderIds.ids.add(line.salesOrderId);
            }
          }
        }

        if (
          countsOnly ||
          (page?.bucket && bucketName !== page.bucket) ||
          bucket.count <= (page?.offset ?? 0) ||
          bucket.shipments.length >= BUCKET_PAGE_SIZE
        ) {
          continue;
        }

        if (bucketName === 'needs_info') {
          needsInfoTargets.push({
            id: shipment.id,
            recipientSnapshot: shipment.recipientSnapshot,
            manifestVersion: shipment.manifestVersion,
          });
        }

        const names = shipmentLines.map((line) => line.skuName);

        const recipientName = bucketName === 'ready' ? recipientNameOf(shipment.recipientSnapshot) : null;

        bucket.shipments.push({
          shipmentId: shipment.id,
          status: shipment.status,
          ...(holds.get(shipment.id) && { stockHold: holds.get(shipment.id) }),
          orderNos: uniqueInOrder(shipmentLines.flatMap((line) => line.displayOrderNo ?? line.channelOrderId ?? [])),
          orderCount: new Set(shipmentLines.map((line) => line.salesOrderId)).size,
          orderedAt: boxOrderedAt?.toISOString() ?? null,
          ...(recipientName && { recipient: { shipmentId: shipment.id, name: recipientName } }),
          ...(bucketName === 'mergeable' &&
            groupByShipment.has(shipment.id) && {
              mergeGroup: mergeGroupOf(shipment.id, groupByShipment.get(shipment.id)),
            }),
          itemSummary: names.length > 1 ? `${names[0]} 외 ${names.length - 1}건` : (names[0] ?? ''),
          totalQty: shipmentLines.reduce((total, line) => total + line.qty, 0),
          single,
          reason: null,
          lines: quantities.map((line) => ({
            name: line.name,
            qty: line.qty,
            reservedQty: Math.min(line.qty, line.confirmedQty),
          })),
          split: splits.get(shipment.id) ?? null,
          shortPick,
          batchReturn: exit
            ? {
                batchNumber: exit.batchNumber,
                exitedAt: exit.exitedAt.toISOString(),
                ...batchExitReasonOf(exit.exclusionReason),
                needsNewWaybill: newWaybills.has(shipment.id),
              }
            : null,
          recallReturn: recall
            ? {
                recalledAt: recall.recalledAt.toISOString(),
                reasonCode: recall.reasonCode,
                reason: recall.reason,
                needsNewWaybill: newWaybills.has(shipment.id),
              }
            : null,
          owner: owner.key === OUR_HOLDER_KEY ? null : { id: owner.key, name: owner.name },
          apartReasons,
          stockGiven: null,
          // 줄 없는 상자는 받을 재고도 없다 — 기본 순위로 보인다
          allocationTier: combinedTierOf(shipmentLines.flatMap((line) => line.allocationTier ?? [])) ?? 'normal',
          fulfillmentOrderIds: [...new Set(shipmentLines.flatMap((line) => line.fulfillmentOrderId ?? []))].sort(),
        });
      }

      if (countsOnly) {
        return { warehouseId, buckets, awaitingMatchingCount: backlog.count, holders: [], ...tallyFields(tally) };
      }

      await this.fillWaybillFailures(trx, buckets.find((entry) => entry.bucket === 'resume')?.shipments ?? []);
      await this.fillNeedsInfo(trx, buckets.find((entry) => entry.bucket === 'needs_info')?.shipments ?? [], {
        targets: needsInfoTargets,
        untrusted: untrustedIds,
      });
      await this.fillLineImages(
        trx,
        buckets.flatMap(({ shipments }) => shipments),
        quantitiesByShipment,
      );
      await this.fillShortageStock(
        trx,
        warehouseId,
        buckets.flatMap(({ bucket, shipments }) => (bucket === 'unavailable' || bucket === 'partial' ? shipments : [])),
        quantitiesByShipment,
      );
      await this.fillStockGiven(
        trx,
        buckets.flatMap(({ bucket, shipments }) => (bucket === 'unavailable' || bucket === 'partial' ? shipments : [])),
      );

      return {
        warehouseId,
        buckets,
        awaitingMatchingCount: backlog.count,
        // 자사를 맨 앞에, 업체는 이름순
        holders: [...holders.values()].sort(
          (a, b) => Number(b.key === OUR_HOLDER_KEY) - Number(a.key === OUR_HOLDER_KEY) || a.name.localeCompare(b.name),
        ),
        ...tallyFields(tally),
        ...keywordScope,
      };
    }, tx);
  }

  // 정보 부족 상자에 고쳐야 할 것을 모두 싣는다. 첫 항목이 사유다 — 분류와 같은 판정이다.
  private async fillNeedsInfo(
    trx: DbTx,
    shipments: PreparationBucketDto['shipments'],
    input: {
      targets: { id: string; recipientSnapshot: unknown; manifestVersion: number }[];
      untrusted: Map<string, Set<string>>;
    },
  ): Promise<void> {
    if (shipments.length === 0) {
      return;
    }

    const lines = await loadNeedsInfoLines(
      trx,
      shipments.map((shipment) => shipment.shipmentId),
    );
    const targets = new Map(input.targets.map((target) => [target.id, target]));

    for (const shipment of shipments) {
      const target = targets.get(shipment.shipmentId);
      const shipmentLines = lines.get(shipment.shipmentId) ?? [];
      const issues = needsInfoIssues({
        lines: shipmentLines,
        recipientSnapshot: target?.recipientSnapshot,
        untrustedSkuIds: input.untrusted.get(shipment.shipmentId) ?? new Set(),
      });

      shipment.needsInfo = issues;
      shipment.reason = issues[0] ? needsInfoReasonText(issues[0]) : null;

      if (target && issues.some((issue) => issue.kind === 'shipping_profile_mixed')) {
        shipment.profileSplit = {
          manifestVersion: target.manifestVersion,
          lines: shipmentLines.map((line) => ({
            id: line.lineId,
            lineVersion: line.lineVersion,
            qty: line.qty,
            skuId: line.skuId,
            skuName: line.skuName,
            skuCode: line.skuCode,
            deliveryProfile: line.profileId ? { id: line.profileId, name: line.profileName ?? '' } : null,
          })),
        };
      }
    }
  }

  // 출고불가·부분출고 상자가 순위 변경으로 재고를 잃은 마지막 기록을 싣는다. 우선 상자는 빼고(옛 우선할당과 같은 조건)
  private async fillStockGiven(trx: DbTx, shipments: PreparationBucketDto['shipments']): Promise<void> {
    const waiting = shipments.filter((shipment) => shipment.allocationTier !== 'priority');
    const given = await loadStockGiven(
      trx,
      waiting.map((shipment) => shipment.shipmentId),
    );
    for (const shipment of waiting) shipment.stockGiven = given.get(shipment.shipmentId) ?? null;
  }

  // 출고불가·부분출고 상자의 모자란 줄마다 이 창고 재고·다른 상자 몫과 들어올 예정을 싣는다.
  // 내역보기 표가 상품 줄마다 대표 이미지를 보인다
  private async fillLineImages(
    trx: DbTx,
    shipments: PreparationBucketDto['shipments'],
    quantitiesByShipment: Map<string, PreparationLineQuantity[]>,
  ): Promise<void> {
    const images = await readSkuImageFileIds(
      trx,
      shipments.flatMap((shipment) => (quantitiesByShipment.get(shipment.shipmentId) ?? []).map((line) => line.skuId)),
    );

    for (const shipment of shipments) {
      const quantities = quantitiesByShipment.get(shipment.shipmentId) ?? [];

      shipment.lines = shipment.lines.map((line, index) => {
        const skuId = quantities[index]?.skuId;

        return skuId ? { ...line, imageFileId: images.get(skuId)?.[0] ?? null } : line;
      });
    }
  }

  private async fillShortageStock(
    trx: DbTx,
    warehouseId: string,
    shipments: PreparationBucketDto['shipments'],
    quantitiesByShipment: Map<string, PreparationLineQuantity[]>,
  ): Promise<void> {
    if (shipments.length === 0) {
      return;
    }

    const isShort = (line: PreparationLineQuantity) => line.confirmedQty < line.qty;
    const skuIds = uniqueInOrder(
      shipments.flatMap((shipment) =>
        (quantitiesByShipment.get(shipment.shipmentId) ?? []).filter(isShort).map((line) => line.skuId),
      ),
    );
    const stock = await loadWarehouseStock(trx, warehouseId, skuIds);
    const waiting = await loadWaitingQuantities(trx, warehouseId, skuIds);
    const scope = await readPipelineScope(trx, warehouseId);
    const pipeline = new Map(
      scope.elsewhere
        ? (await this.inboundPipeline.read(trx, { skuIds, toWarehouseId: warehouseId })).map((row) => [row.skuId, row])
        : [],
    );

    for (const shipment of shipments) {
      const quantities = quantitiesByShipment.get(shipment.shipmentId) ?? [];

      shipment.lines = shipment.lines.map((line, index) => {
        const quantity = quantities[index];

        if (!quantity || !isShort(quantity)) {
          return line;
        }

        const { skuId } = quantity;
        // 같은 상품이 이 상자의 다른 줄에 잡은 몫도 이 상자 것이다
        const ownReserved = quantities
          .filter((entry) => entry.skuId === skuId)
          .reduce((total, entry) => total + entry.confirmedQty, 0);

        return {
          ...line,
          stock: {
            skuId,
            ...shortageStockOf(
              { ...(stock.get(skuId) ?? { onHand: 0, reserved: 0 }), waiting: waiting.get(skuId) ?? 0 },
              pipeline.get(skuId),
              ownReserved,
              scope,
            ),
          },
        };
      });
    }
  }

  // «이어서 하기» 상자는 송장 단계에서 멈춘 것이다 — 마지막 송장 기록으로 이유를 보인다.
  private async fillWaybillFailures(trx: DbTx, shipments: PreparationBucketDto['shipments']): Promise<void> {
    if (shipments.length === 0) {
      return;
    }

    const rows = await trx
      .select({
        shipmentId: wmsTables.waybills.shipmentId,
        status: wmsTables.waybills.status,
        lastError: wmsTables.waybills.lastError,
      })
      .from(wmsTables.waybills)
      .where(
        inArray(
          wmsTables.waybills.shipmentId,
          shipments.map((shipment) => shipment.shipmentId),
        ),
      )
      .orderBy(desc(wmsTables.waybills.createdAt), desc(wmsTables.waybills.id));
    const latest = new Map<string, (typeof rows)[number]>();

    for (const row of rows) {
      if (!latest.has(row.shipmentId)) {
        latest.set(row.shipmentId, row);
      }
    }

    for (const shipment of shipments) {
      const waybill = latest.get(shipment.shipmentId);

      const failure = waybill ? waybillFailure(waybill) : null;

      shipment.reason = failure?.text ?? null;
      shipment.carrierCode = failure?.code ?? null;
    }
  }

  // 상자별 라인의 주문 수량과 confirmed 예약 합. 분류와 «있는 것만 먼저 보내기»가 같은 계산을 쓴다.
  async lineQuantities(shipmentIds: string[], tx?: DbTx): Promise<Map<string, PreparationLineQuantity[]>> {
    return this.dbService.run(async (trx) => {
      const quantityLines = await trx
        .select({
          id: wmsTables.shipmentLines.id,
          shipmentId: wmsTables.shipmentLines.shipmentId,
          skuId: wmsTables.shipmentLines.skuId,
          qty: wmsTables.shipmentLines.qty,
          name: wmsTables.skus.name,
        })
        .from(wmsTables.shipmentLines)
        .innerJoin(wmsTables.skus, eq(wmsTables.skus.id, wmsTables.shipmentLines.skuId))
        .where(inArray(wmsTables.shipmentLines.shipmentId, shipmentIds))
        .orderBy(asc(wmsTables.shipmentLines.createdAt), asc(wmsTables.shipmentLines.id));
      const reservations = await trx
        .select({
          lineId: wmsTables.stockReservations.targetId,
          quantity: sql`sum(${wmsTables.stockReservations.quantity})`.mapWith(Number),
        })
        .from(wmsTables.stockReservations)
        .innerJoin(wmsTables.shipmentLines, eq(wmsTables.shipmentLines.id, wmsTables.stockReservations.targetId))
        .where(
          and(
            inArray(wmsTables.shipmentLines.shipmentId, shipmentIds),
            eq(wmsTables.stockReservations.status, 'confirmed'),
            eq(wmsTables.stockReservations.targetType, 'SHIPMENT_LINE'),
          ),
        )
        .groupBy(wmsTables.stockReservations.targetId);
      const confirmedByLine = new Map(reservations.map((reservation) => [reservation.lineId, reservation.quantity]));
      const quantitiesByShipment = new Map<string, PreparationLineQuantity[]>();

      for (const line of quantityLines) {
        const shipmentLines = quantitiesByShipment.get(line.shipmentId) ?? [];

        shipmentLines.push({
          name: line.name,
          skuId: line.skuId,
          qty: line.qty,
          confirmedQty: confirmedByLine.get(line.id) ?? 0,
        });
        quantitiesByShipment.set(line.shipmentId, shipmentLines);
      }

      return quantitiesByShipment;
    }, tx);
  }
}
