import { Inject, Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { sql } from 'drizzle-orm';
import { findPermission, Permission, PermissionCheckpoints } from '@app/authorization';
import { ForbiddenError, NotFoundError } from '@app/shared';
import { DbTx, wmsSchema } from '../inventory/schema/inventory.schema';
import { ShipmentPlanningActor } from '../fulfillment/dto/shipment-planning.dto';
import { FulfillmentCommandService } from '../fulfillment/services/fulfillment-command.service';
import { SalesOrderAmendmentsService } from '../sales-order/services/sales-order-amendments.service';
import { authzSubjectOf } from '../../platform/auth/system-actor';
import { OrderEditInProgressError, OrderEditPreviewStaleError, OrderEditRefusedError } from './order-edit.errors';
import { orderEditToken } from './order-edit-token';
import { OrderEditTargetReader } from './order-edit-target.reader';
import {
  ApplyContext,
  DelegatedOrderEditHandler,
  HandlerApplied,
  ORDER_EDIT_HANDLERS,
  OrderEditApplyResult,
  OrderEditEffect,
  OrderEditHandler,
  OrderEditInput,
  OrderEditKind,
  OrderEditPreviewResult,
  OrderEditRefusal,
  TransactionOrderEditHandler,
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
 * 주문 하나의 적용을 하나씩만 — 키가 다른 두 적용이 같은 주문에서 둘 다 «지문 그대로»를 통과하지 못하게(트랜잭션 끝에 풀림).
 * 이 잠금은 관문의 적용만 잡는다. 기다리지 않는다: 다른 편집이 쥐고 있으면 바로 409 `ORDER_EDIT_IN_PROGRESS` — 기다리는 적용마다 풀
 * 연결을 하나씩 쥐는데, 위임 편집은 느린 커널 호출 동안 잠금을 쥐어 대기열이 커널 자신의 연결까지 말릴 수 있다.
 */
async function lockOrderForEdit(tx: DbTx, salesOrderId: string): Promise<void> {
  const [row] = await tx.execute<{ locked: boolean }>(
    sql`SELECT pg_try_advisory_xact_lock(hashtext(${`order_edit:${salesOrderId}`})) AS locked`,
  );
  if (row?.locked !== true) throw new OrderEditInProgressError();
}

/** 편집 기록의 메모 — 사유 글을 앞에, 메모가 있으면 « — » 로 잇는다(사유 글이 기록에서 사라지지 않게) */
export function orderEditNote(reason: string, note: string | null | undefined): string | null {
  const parts = [reason.trim(), note?.trim() ?? ''].filter((part) => part.length > 0);
  return parts.length > 0 ? parts.join(' — ') : null;
}

/**
 * 주문 편집 관문 — 편집 종류(`kind`)로 처리기를 골라 미리보기·적용을 한 길로 지나게 한다(설계 §5.2·§5.3).
 *
 * 미리보기: 주문 확인(없으면 404, 취소·타임아웃이면 거절) → 처리기 `permission` 확인 → 처리기 미리보기 → 그 상태가 더 요구하는
 * 권한(`permissions`) 확인(없으면 `ORDER_EDIT_NOT_PERMITTED` 거절) → 지문으로 토큰. 읽기만 한다.
 * 적용(한 트랜잭션, `order_edit.apply` 커맨드 멱등):
 *  ⓪ 주문별 advisory 잠금 — 같은 주문의 적용은 한 번에 하나. 기다리지 않고 409 `ORDER_EDIT_IN_PROGRESS`
 *  ① 그 편집 커널의 권한을 checkpoint 로 확인 — 관문이 권한 우회로가 되지 않게(403)
 *  ② 주문 확인 ③ 처리기 미리보기를 다시 — 거절이면 409 그 거절 코드(그 계획이 ⑤ 적용에 넘어간다), 상태가 더 요구하는 권한이
 *     없으면 403
 *  ④ 다시 계산한 토큰(편집 인자 포함)이 미리보기 토큰과 다르면 409 `ORDER_EDIT_PREVIEW_STALE`
 *  ⑤ 처리기 적용(커널) ⑥ 커널이 기록을 안 썼으면 관문이 한 행 쓴다 ⑦ 응답을 커맨드 행에 남긴다
 * 어느 단계에서 던져도 트랜잭션째 되돌아가고 커맨드 행도 남지 않아, 같은 키로 다시 보내면 다시 시도된다.
 * 위임 편집(`mode: 'delegated'`)은 ① 뒤에 «커널이 이 키로 이미 끝났나»를 보고, 끝났으면 ②~④ 를 건너뛴다. ⑤ 는 커널을 관문
 * 트랜잭션 밖(다른 연결)에서 부르고, 커널이 남긴 결과를 읽어 ⑥ 을 한다 — 응답 `status` 는 그 기록의 상태다.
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

  async preview(
    salesOrderId: string,
    edit: OrderEditInput,
    actor: ShipmentPlanningActor,
    tx?: DbTx,
  ): Promise<OrderEditPreviewResult> {
    const handler = this.handlerOf(edit.kind);
    return this.dbService.run(async (trx) => {
      const closed = await this.orderRefusal(trx, salesOrderId);
      if (closed) return { kind: edit.kind, allowed: false, refusal: closed, token: null, effects: [] };
      // 처리기의 권한이 없으면 처리기 미리보기를 부르지 않는다 — 읽은 값(예: 같은 비밀번호)이 새지 않게
      const lacking = this.lackingPermissionRefusal(actor, [handler.permission]);
      if (lacking) return { kind: edit.kind, allowed: false, refusal: lacking, token: null, effects: [] };
      const seen = await handler.preview(trx, salesOrderId, edit);
      if (seen.refusal) return { kind: edit.kind, allowed: false, refusal: seen.refusal, token: null, effects: [] };
      const stateLacking = this.lackingPermissionRefusal(actor, seen.permissions);
      if (stateLacking) return { kind: edit.kind, allowed: false, refusal: stateLacking, token: null, effects: [] };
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
    const ctx: ApplyContext = {
      salesOrderId,
      actor,
      reason: input.reason,
      reasonCode: input.reasonCode ?? null,
      note: input.note ?? null,
      requestChannel: input.requestChannel ?? null,
      csCaseId: input.csCaseId ?? null,
      kernelKey: `${idempotencyKey.trim()}:${edit.kind}`,
    };
    return this.commands.execute<OrderEditApplyResult>(
      { commandType: COMMAND_TYPE, idempotencyKey, canonicalRequest: { ...input, actorId: actor.id } },
      async (trx) => {
        await lockOrderForEdit(trx, salesOrderId);
        this.requirePermissions(actor, [handler.permission]);
        const response =
          handler.mode === 'delegated'
            ? await this.applyDelegated(trx, handler, input, ctx)
            : await this.applyInTransaction(trx, handler, input, ctx);
        return { response, resourceType: 'sales_order_amendment', resourceId: response.amendmentId };
      },
      tx,
    );
  }

  /** 관문 트랜잭션 안에서 커널 — 미리보기를 다시 보고 그 계획으로 적용한 뒤 기록한다 */
  private async applyInTransaction(
    trx: DbTx,
    handler: TransactionOrderEditHandler,
    input: OrderEditApplyInput,
    ctx: ApplyContext,
  ): Promise<OrderEditApplyResult> {
    const { plan } = await this.verifiedPreview(trx, handler, input, ctx.actor);
    const applied = await handler.apply(trx, ctx, input.edit, plan);
    return this.record(trx, input, ctx.actor, applied, 'applied');
  }

  /**
   * 위임 편집 — 커널이 자기 트랜잭션을 쥔다. 커널이 이 키로 이미 끝났으면(재시도) 주문 확인·미리보기·토큰을 건너뛴다 — 전체 취소 뒤엔
   * 주문이 닫혀 미리보기가 거절하기 때문이다. 그래도 커널은 같은 키로 다시 부른다. 본문이 첫 요청과 다르면 거절하는 것은 처리기마다의
   * 몫이다 — 커널이 재생하며 판정하거나(취소의 수기 갈래), 커널이 대조 없이 앞 결과를 돌려주면 `settle` 이 판정한다(취소의 자사몰 갈래).
   * 커널이 던지면 커맨드 트랜잭션째 되돌아가 같은 키로 다시 시도할 수 있고, 커널이 커밋한 뒤 기록 전에 죽으면 다음 시도가 재시도 갈래로 온다.
   */
  private async applyDelegated(
    trx: DbTx,
    handler: DelegatedOrderEditHandler,
    input: OrderEditApplyInput,
    ctx: ApplyContext,
  ): Promise<OrderEditApplyResult> {
    const done = await handler.kernelDone(trx, ctx.salesOrderId, ctx.kernelKey, input.edit);
    const previewEffects = done ? [] : (await this.verifiedPreview(trx, handler, input, ctx.actor)).effects;
    // 관문 트랜잭션을 연 채로 커널을 부른다 — 커널은 다른 연결에서 판매주문·출고 행을 잠근다. 여기까지 관문 트랜잭션이 쥔 것은
    // advisory 잠금 둘(주문 편집·커맨드 키)과 커맨드 행뿐이어야 한다 — 앞 단계(미리보기·kernelDone)는 행을 잠그지도 쓰지도 않는다.
    // 앞 단계가 행을 잠그거나 쓰면 커널이 그 행에서 기다려 자기 교착이다. settle 은 커널이 커밋한 뒤라 써도 된다.
    await handler.delegate(ctx, input.edit);
    const settled = await handler.settle(trx, ctx, input.edit);
    return this.record(
      trx,
      input,
      ctx.actor,
      { ...settled, effects: [...previewEffects, ...settled.effects] },
      settled.status,
    );
  }

  /**
   * 적용 앞의 판정 — 주문 확인 → 처리기 미리보기(거절이면 409 그 거절 코드) → 상태가 더 요구하는 권한(403) → 토큰 대조(409 STALE).
   * 통과한 미리보기의 계획·효과를 돌려준다.
   */
  private async verifiedPreview(
    trx: DbTx,
    handler: OrderEditHandler,
    input: OrderEditApplyInput,
    actor: ShipmentPlanningActor,
  ): Promise<{ plan: unknown; effects: OrderEditEffect[] }> {
    const { salesOrderId, edit } = input;
    const closed = await this.orderRefusal(trx, salesOrderId);
    if (closed) throw new OrderEditRefusedError(closed);
    const seen = await handler.preview(trx, salesOrderId, edit);
    if (seen.refusal) throw new OrderEditRefusedError(seen.refusal);
    this.requirePermissions(actor, seen.permissions);
    if (orderEditToken({ kind: edit.kind, salesOrderId, edit, fingerprint: seen.fingerprint }) !== input.previewToken) {
      throw new OrderEditPreviewStaleError();
    }
    return { plan: seen.plan, effects: seen.effects };
  }

  /** 커널이 기록을 안 썼으면 관문이 한 행 쓰고, 다른 주문에도 같은 사유·메모·작업자로 한 행씩 — 응답을 만든다 */
  private async record(
    trx: DbTx,
    input: OrderEditApplyInput,
    actor: ShipmentPlanningActor,
    applied: HandlerApplied,
    status: string,
  ): Promise<OrderEditApplyResult> {
    const { salesOrderId } = input;
    const reasonCode = input.reasonCode ?? DEFAULT_REASON_CODE;
    const note = orderEditNote(input.reason, input.note);
    const amendmentId =
      applied.amendmentId ??
      (await this.amendments.recordOperatorEdit(
        { salesOrderId, deltas: applied.deltas, reasonCode, note, actorId: actor.id, links: applied.links },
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
            reasonCode,
            note,
            actorId: actor.id,
            links: related.links,
          },
          trx,
        ),
      );
    }
    return { kind: input.edit.kind, amendmentId, relatedAmendmentIds, status, effects: applied.effects };
  }

  /** 사람에게 없는 권한만 한국어 문구로 — 모두 있으면 null */
  private lackingMessage(actor: ShipmentPlanningActor, keys: Permission[]): string | null {
    const subject = authzSubjectOf(actor);
    const lacking = keys.filter((key) => !this.checkpoints.check('order_edit.kind', subject, [key]));
    if (lacking.length === 0) return null;
    return `이 편집에 필요한 권한이 없습니다: ${lacking.map((key) => findPermission(key)?.label ?? key).join(', ')}`;
  }

  private lackingPermissionRefusal(actor: ShipmentPlanningActor, keys: Permission[]): OrderEditRefusal | null {
    const message = this.lackingMessage(actor, keys);
    return message ? { code: 'ORDER_EDIT_NOT_PERMITTED', message } : null;
  }

  /** 적용 쪽 — 미리보기와 같은 문구의 403 */
  private requirePermissions(actor: ShipmentPlanningActor, keys: Permission[]): void {
    const message = this.lackingMessage(actor, keys);
    if (message) throw new ForbiddenError(message);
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
