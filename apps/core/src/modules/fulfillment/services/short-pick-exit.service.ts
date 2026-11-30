import { ConflictException, Injectable } from '@nestjs/common';
import { transitionShipments } from '../shipment/shipment-lifecycle';
import { and, eq } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { WaybillService } from '../waybill/waybill.service';
import { isVoidableOnExit } from './exit-waybill';
import { ShortPickOperationIntentProof, shortPickOperationIntentOf } from './batch-inventory-session.service';
import { StockAllocationSettler } from '../stock-allocation/allocation-settler';
import { readShipmentStockKeys } from '../stock-allocation/allocation-inputs.reader';

const OPS = wmsTables.shipmentOperations;
const MEMBERS = wmsTables.shipmentOperationMembers;

function conflict(code: string, message: string): ConflictException {
  return new ConflictException({ code, message });
}

/**
 * 결품으로 빠지는 박스의 마무리(스펙 §9-5, PR 4 계획이 정함 3·7). 나가기(`BoxWithdrawalService.exitIfDrained`)와
 * 전체 취소의 넘겨받기(`escalate`)만 부른다. 호출자가 구성요소·작업 항목·세션을 이미 잡았고, 결품 오퍼레이션 행은 그 뒤에 잡는다.
 */
@Injectable()
export class ShortPickExitService {
  constructor(
    private readonly waybills: WaybillService,
    private readonly audit: AuditService,
    private readonly allocationSettler: StockAllocationSettler,
  ) {}

  /** 작업 항목이 기다리는 오퍼레이션이 진행 중인 결품이면 그 의도(행을 잠근다). 아니면 null. */
  async pendingFor(
    workItem: { id: string; waitingOperationId: string | null },
    trx: DbTx,
  ): Promise<ShortPickOperationIntentProof | null> {
    if (!workItem.waitingOperationId) return null;
    const [operation] = await trx
      .select({ type: OPS.type, status: OPS.status, snapshot: OPS.beforeManifestSnapshot })
      .from(OPS)
      .where(eq(OPS.id, workItem.waitingOperationId))
      .limit(1)
      .for('update');
    if (operation?.type !== 'short_pick' || operation.status !== 'pending') return null;
    const intent = shortPickOperationIntentOf(operation.snapshot);
    if (!intent || intent.operationId !== workItem.waitingOperationId || intent.workItemId !== workItem.id) {
      throw new Error(
        `Short-pick operation ${workItem.waitingOperationId} does not belong to work item ${workItem.id}`,
      );
    }
    return intent;
  }

  /**
   * 송장 로컬 무효화 → 박스 draft → 배정 맞추기 → 오퍼레이션 completed. 한 트랜잭션(호출자의 것).
   *
   * 부족분의 예약을 따로 풀지 않는다. 결품은 원장을 고치지 않으므로(바로잡기는 실사·조정의 몫) draft 로 돌아온 줄은
   * 맞추기에서 제 순서대로 다시 받는다 — 재고가 그대로면 같은 줄이 곧바로 전량을 다시 받는다(설계 §11, 옛 구조에서도
   * 10초 재시도가 같은 결과를 냈다). 다시 부르는 재생은 없다: 오퍼레이션이 pending 일 때만 의도가 나오고(`pendingFor`)
   * 끝에서 completed 로 CAS 하며, 박스 전이도 planned 에서만 된다.
   */
  async finish(
    intent: ShortPickOperationIntentProof,
    ctx: { actorId: string; operationId: string },
    trx: DbTx,
  ): Promise<{ voidedWaybillId: string | null }> {
    await this.assertOwnsShipment(intent, trx);
    const active = await this.waybills.getActiveWaybill(intent.shipmentId, trx);
    if (active && !isVoidableOnExit(active)) {
      throw conflict(
        'WITHDRAWAL_WAYBILL_NOT_VOIDABLE',
        `Waybill ${active.id} is ${active.status}; resolve it before the short-picked box can leave its batch`,
      );
    }
    if (active) {
      await this.waybills.void(
        active.id,
        { reason: `short_pick:${intent.reason}` },
        `short-pick-exit:${intent.operationId}`,
        { id: ctx.actorId, roles: [] },
        trx,
      );
    }
    const [shipment] = await trx
      .select()
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, intent.shipmentId))
      .limit(1)
      .for('update');
    if (!shipment) {
      throw conflict('SHIPMENT_STALE_MANIFEST_VERSION', `Shipment ${intent.shipmentId} changed before short-pick exit`);
    }
    const [drafted] = await transitionShipments(trx, {
      shipmentIds: [shipment.id],
      from: ['planned'],
      to: 'draft',
      expect: { manifestVersion: shipment.manifestVersion },
      stale: () =>
        conflict('SHIPMENT_STALE_MANIFEST_VERSION', `Shipment ${intent.shipmentId} changed before short-pick exit`),
    });
    // 고정분이던 줄이 수요 줄로 돌아왔다 — 그 상자 줄의 키를 맞춘다(작업 항목은 호출자가 이미 뺐다)
    // 결품 보고는 채우기 계획(`planRefill` → `lockSkuCapacities`)으로 (SKU, 창고) 잠금을 쥔 채 여기 온다 — 잠금 순서의 역순이라
    // 교착이면 409(STOCK_ALLOCATION_BUSY)로 끝난다. 받아들인 자리다(최종 리뷰 B-M1)
    await this.allocationSettler.settle(
      await readShipmentStockKeys(trx, shipment.id),
      { kind: 'shipment', operation: 'short-pick', shipmentId: shipment.id },
      trx,
    );
    const after = {
      outcome: 'exited',
      shipment: drafted,
      retiredWorkItemId: intent.workItemId,
      voidedWaybillId: active?.id ?? null,
    };
    await this.complete(intent, after, drafted.manifestVersion, trx);
    await this.audit.logUserActionRequired(
      'shipment.short_pick.completed',
      'fulfillment',
      `Short pick operation ${intent.operationId} returned shipment ${intent.shipmentId} to Draft`,
      { userId: ctx.actorId },
      { operationId: intent.operationId, commandId: ctx.operationId, after },
      trx,
    );
    return { voidedWaybillId: active?.id ?? null };
  }

  /** 전체 취소가 넘겨받는다 — 결품 오퍼레이션만 닫는다. 예약·송장·박스는 취소 완료가 정리한다(정한 것 7). */
  async supersede(intent: ShortPickOperationIntentProof, cancellationOperationId: string, trx: DbTx): Promise<void> {
    await this.complete(intent, { outcome: 'superseded', supersededByOperationId: cancellationOperationId }, null, trx);
  }

  /**
   * 이 결품 오퍼레이션이 이 박스를 원본으로 쥐고 있는가 — 원본 멤버 행을 잠가 본다(오퍼레이션 → 멤버 → 박스 순).
   * 예약을 풀던 때 그 길(`invalidateForShortPick`)이 하던 소유 검증 가운데 예약과 상관없는 것을 여기로 옮겼다.
   */
  private async assertOwnsShipment(intent: ShortPickOperationIntentProof, trx: DbTx): Promise<void> {
    const [member] = await trx
      .select({ shipmentId: MEMBERS.shipmentId })
      .from(MEMBERS)
      .where(
        and(
          eq(MEMBERS.operationId, intent.operationId),
          eq(MEMBERS.shipmentId, intent.shipmentId),
          eq(MEMBERS.role, 'source'),
        ),
      )
      .limit(1)
      .for('update');
    if (!member) {
      throw conflict(
        'SHORT_PICK_OPERATION_OWNER_MISSING',
        `Short-pick operation ${intent.operationId} does not own shipment ${intent.shipmentId}`,
      );
    }
  }

  private async complete(
    intent: ShortPickOperationIntentProof,
    after: Record<string, unknown>,
    afterManifestVersion: number | null,
    trx: DbTx,
  ): Promise<void> {
    await trx
      .update(wmsTables.shipmentOperationMembers)
      .set({ ...(afterManifestVersion === null ? {} : { afterManifestVersion }), afterManifestSnapshot: after })
      .where(
        and(
          eq(MEMBERS.operationId, intent.operationId),
          eq(MEMBERS.shipmentId, intent.shipmentId),
          eq(MEMBERS.role, 'source'),
        ),
      );
    const [done] = await trx
      .update(OPS)
      .set({ status: 'completed', afterManifestSnapshot: after, lastError: null, completedAt: new Date() })
      .where(and(eq(OPS.id, intent.operationId), eq(OPS.status, 'pending')))
      .returning({ id: OPS.id });
    if (!done)
      throw conflict('SHORT_PICK_OPERATION_STALE', `Short-pick operation ${intent.operationId} is no longer pending`);
  }
}
