import { Inject, Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { sql } from 'drizzle-orm';
import { PermissionCheckpoints } from '@app/authorization';
import { ForbiddenError, NotFoundError } from '@app/shared';
import { DbTx, wmsSchema } from '../inventory/schema/inventory.schema';
import { ShipmentPlanningActor } from '../fulfillment/dto/shipment-planning.dto';
import { FulfillmentCommandService } from '../fulfillment/services/fulfillment-command.service';
import { SalesOrderAmendmentsService } from '../sales-order/services/sales-order-amendments.service';
import { authzSubjectOf } from '../../platform/auth/system-actor';
import { OrderEditPreviewStaleError, OrderEditRefusedError } from './order-edit.errors';
import { orderEditToken } from './order-edit-token';
import { OrderEditTargetReader } from './order-edit-target.reader';
import {
  ORDER_EDIT_HANDLERS,
  OrderEditApplyResult,
  OrderEditHandler,
  OrderEditInput,
  OrderEditKind,
  OrderEditPreviewResult,
  OrderEditRefusal,
} from './order-edit.types';

const COMMAND_TYPE = 'order_edit.apply';
/** 사유 코드 없이 적용된 편집의 기록 사유 코드 */
const DEFAULT_REASON_CODE = 'cs_edit';
const CLOSED_ORDER_STATUSES: readonly string[] = ['cancelled', 'timeout'];

export interface OrderEditApplyInput {
  salesOrderId: string;
  edit: OrderEditInput;
  previewToken: string;
  reason: string;
  reasonCode?: string;
  note?: string;
  requestChannel?: string;
  csCaseId?: string;
}

/**
 * 주문 하나의 적용을 줄 세운다 — 키가 다른 두 적용이 같은 주문에서 둘 다 «지문 그대로»를 통과하지 못하게(트랜잭션 끝에 풀림).
 * 이 잠금은 관문의 적용만 잡는다.
 */
async function lockOrderForEdit(tx: DbTx, salesOrderId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`order_edit:${salesOrderId}`}))`);
}

/** 편집 기록의 메모 — 사유 글을 앞에, 메모가 있으면 « — » 로 잇는다(사유 글이 기록에서 사라지지 않게) */
export function orderEditNote(reason: string, note: string | null | undefined): string | null {
  const parts = [reason.trim(), note?.trim() ?? ''].filter((part) => part.length > 0);
  return parts.length > 0 ? parts.join(' — ') : null;
}

/**
 * 주문 편집 관문 — 편집 종류(`kind`)로 처리기를 골라 미리보기·적용을 한 길로 지나게 한다(설계 §5.2·§5.3).
 *
 * 미리보기: 주문 확인(없으면 404, 취소·타임아웃이면 거절) → 처리기 미리보기 → 지문으로 토큰. 읽기만 한다.
 * 적용(한 트랜잭션, `order_edit.apply` 커맨드 멱등):
 *  ⓪ 주문별 advisory 잠금 — 같은 주문의 적용은 한 번에 하나
 *  ① 그 편집 커널의 권한을 checkpoint 로 확인 — 관문이 권한 우회로가 되지 않게(403)
 *  ② 주문 확인 ③ 처리기 미리보기를 다시 — 거절이면 409 그 거절 코드(그 계획이 ⑤ 적용에 넘어간다)
 *  ④ 다시 계산한 토큰(편집 인자 포함)이 미리보기 토큰과 다르면 409 `ORDER_EDIT_PREVIEW_STALE`
 *  ⑤ 처리기 적용(커널) ⑥ 커널이 기록을 안 썼으면 관문이 한 행 쓴다 ⑦ 응답을 커맨드 행에 남긴다
 * 어느 단계에서 던져도 트랜잭션째 되돌아가고 커맨드 행도 남지 않아, 같은 키로 다시 보내면 다시 시도된다.
 */
@Injectable()
export class OrderEditManager {
  private readonly handlers: ReadonlyMap<OrderEditKind, OrderEditHandler>;

  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
    private readonly targets: OrderEditTargetReader,
    private readonly commands: FulfillmentCommandService,
    private readonly amendments: SalesOrderAmendmentsService,
    private readonly checkpoints: PermissionCheckpoints,
    @Inject(ORDER_EDIT_HANDLERS) handlers: OrderEditHandler[],
  ) {
    const byKind = new Map<OrderEditKind, OrderEditHandler>();
    for (const handler of handlers) {
      if (byKind.has(handler.kind)) throw new Error(`order edit handler registered twice: ${handler.kind}`);
      byKind.set(handler.kind, handler);
    }
    this.handlers = byKind;
  }

  async preview(salesOrderId: string, edit: OrderEditInput, tx?: DbTx): Promise<OrderEditPreviewResult> {
    const handler = this.handlerOf(edit.kind);
    return this.dbService.run(async (trx) => {
      const closed = await this.orderRefusal(trx, salesOrderId);
      if (closed) return { kind: edit.kind, allowed: false, refusal: closed, token: null, effects: [] };
      const seen = await handler.preview(trx, salesOrderId, edit);
      if (seen.refusal) return { kind: edit.kind, allowed: false, refusal: seen.refusal, token: null, effects: [] };
      return {
        kind: edit.kind,
        allowed: true,
        refusal: null,
        token: orderEditToken({ kind: edit.kind, salesOrderId, edit, fingerprint: seen.fingerprint }),
        effects: seen.effects,
      };
    }, tx);
  }

  async apply(
    input: OrderEditApplyInput,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
    tx?: DbTx,
  ): Promise<OrderEditApplyResult> {
    const { salesOrderId, edit } = input;
    const handler = this.handlerOf(edit.kind);
    return this.commands.execute<OrderEditApplyResult>(
      { commandType: COMMAND_TYPE, idempotencyKey, canonicalRequest: { ...input, actorId: actor.id } },
      async (trx) => {
        await lockOrderForEdit(trx, salesOrderId);
        if (!this.checkpoints.check('order_edit.kind', authzSubjectOf(actor), [handler.permission])) {
          throw new ForbiddenError(`이 편집(${edit.kind})에 필요한 권한이 없습니다: ${handler.permission}`);
        }
        const closed = await this.orderRefusal(trx, salesOrderId);
        if (closed) throw new OrderEditRefusedError(closed);
        const seen = await handler.preview(trx, salesOrderId, edit);
        if (seen.refusal) throw new OrderEditRefusedError(seen.refusal);
        if (
          orderEditToken({ kind: edit.kind, salesOrderId, edit, fingerprint: seen.fingerprint }) !== input.previewToken
        ) {
          throw new OrderEditPreviewStaleError();
        }

        const applied = await handler.apply(
          trx,
          {
            salesOrderId,
            actor,
            reason: input.reason,
            reasonCode: input.reasonCode ?? null,
            note: input.note ?? null,
            requestChannel: input.requestChannel ?? null,
            csCaseId: input.csCaseId ?? null,
            kernelKey: `${idempotencyKey.trim()}:${edit.kind}`,
          },
          edit,
          seen.plan,
        );
        const amendmentId =
          applied.amendmentId ??
          (await this.amendments.recordOperatorEdit(
            {
              salesOrderId,
              deltas: applied.deltas,
              reasonCode: input.reasonCode ?? DEFAULT_REASON_CODE,
              note: orderEditNote(input.reason, input.note),
              actorId: actor.id,
              links: applied.links,
            },
            trx,
          ));
        const relatedAmendmentIds: string[] = [];
        for (const related of applied.relatedOrders) {
          if (related.salesOrderId === salesOrderId) {
            throw new Error('order edit handler returned a related record for the edited order itself');
          }
          relatedAmendmentIds.push(
            await this.amendments.recordOperatorEdit(
              {
                salesOrderId: related.salesOrderId,
                deltas: related.deltas,
                reasonCode: input.reasonCode ?? DEFAULT_REASON_CODE,
                note: orderEditNote(input.reason, input.note),
                actorId: actor.id,
                links: related.links,
              },
              trx,
            ),
          );
        }
        const response: OrderEditApplyResult = {
          kind: edit.kind,
          amendmentId,
          relatedAmendmentIds,
          effects: applied.effects,
        };
        return { response, resourceType: 'sales_order_amendment', resourceId: amendmentId };
      },
      tx,
    );
  }

  private handlerOf(kind: OrderEditKind): OrderEditHandler {
    const handler = this.handlers.get(kind);
    if (!handler) throw new NotFoundError(`Order edit kind is not supported: ${kind}`);
    return handler;
  }

  /** 주문이 없으면 404, 취소·타임아웃이면 거절 이유, 아니면 null */
  private async orderRefusal(tx: DbTx, salesOrderId: string): Promise<OrderEditRefusal | null> {
    const order = await this.targets.orderState(tx, salesOrderId);
    if (!order) throw new NotFoundError(`Sales order not found: ${salesOrderId}`);
    if (!CLOSED_ORDER_STATUSES.includes(order.status)) return null;
    return { code: 'ORDER_EDIT_ORDER_CLOSED', message: '취소되었거나 기한이 지난 주문은 고칠 수 없습니다' };
  }
}
