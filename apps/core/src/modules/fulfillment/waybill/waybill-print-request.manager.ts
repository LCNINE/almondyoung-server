import { Injectable } from '@nestjs/common';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { DbService, InjectTypedDb } from '@app/db';
import { DbTx, inventorySchema, type WaybillPrintRequest } from '../../inventory/schema/inventory.schema';
import type { PrintRequestOutcome, WaybillPrintRequestDto } from './dto/waybill-print-request.dto';
import { WAYBILL } from './waybill.constants';
import { requirePrintable, WaybillLabelContentAssembler } from './waybill-label-content.assembler';
import { WaybillPrintRequestRepository, type PrintRequestView } from './waybill-print-request.repository';

const E = WAYBILL.ERROR;

function toDto(view: PrintRequestView): WaybillPrintRequestDto {
  return {
    id: view.id,
    shipmentId: view.shipmentId,
    trackingNo: view.trackingNo,
    requestedAt: view.requestedAt.toISOString(),
    attempts: view.attempts,
    lastAttemptAt: view.lastAttemptAt?.toISOString() ?? null,
    outcome: view.outcome,
    closedAt: view.closedAt?.toISOString() ?? null,
  };
}

/**
 * 창고에 남기는 송장 출력 요청. 번호를 발급하지 않고 종이도 뽑지 않는다 — 종이는 창고 담당자가 자기 PC 에서 누를 때 나온다.
 * 라벨 내용은 요청에 담지 않고 출력할 때 다시 그린다.
 */
@Injectable()
export class WaybillPrintRequestManager {
  constructor(
    private readonly requests: WaybillPrintRequestRepository,
    private readonly assembler: WaybillLabelContentAssembler,
    @InjectTypedDb<typeof inventorySchema>() private readonly dbService: DbService<typeof inventorySchema>,
  ) {}

  /** 같은 키의 요청이나 상자에 열린 요청이 있으면 그것을 돌려준다 — 두 번 누르거나 응답을 잃고 다시 눌러도 한 건이다. */
  async request(
    shipmentId: string,
    requestKey: string,
    actor: { id: string },
    tx?: DbTx,
  ): Promise<WaybillPrintRequestDto> {
    return this.dbService.run(async (trx) => {
      const box = await this.requests.warehouseOf(trx, shipmentId);
      if (!box) throw new NotFoundError(`${E.SHIPMENT_NOT_FOUND}: ${shipmentId}`);
      if (!box.warehouseId) {
        throw new ConflictError(`${E.PRINT_REQUEST_NO_WAREHOUSE}: shipment ${shipmentId} has no warehouse`);
      }
      const already = await this.existing(trx, shipmentId, requestKey);
      if (already) return toDto(already);

      requirePrintable(await this.assembler.current(shipmentId, trx));
      await this.requests.insertIfNoneOpen(trx, { shipmentId, requestKey, requestedBy: actor.id });
      const open = await this.existing(trx, shipmentId, requestKey);
      if (!open) throw new ConflictError(`${E.PRINT_REQUEST_CHANGED}: shipment ${shipmentId} request just closed`);
      return toDto(open);
    }, tx);
  }

  async open(warehouseId: string, tx?: DbTx): Promise<WaybillPrintRequestDto[]> {
    return this.dbService.run(async (trx) => (await this.requests.openByWarehouse(trx, warehouseId)).map(toDto), tx);
  }

  async latest(shipmentIds: readonly string[], tx?: DbTx): Promise<WaybillPrintRequestDto[]> {
    return this.dbService.run(async (trx) => (await this.requests.latestByShipments(trx, shipmentIds)).map(toDto), tx);
  }

  /** 프린터로 보내기 전에 부른다. 다른 사람이 먼저 눌렀으면 거절해 같은 송장이 두 장 나오지 않게 한다. */
  async start(id: string, seenAttempts: number, actor: { id: string }, tx?: DbTx): Promise<WaybillPrintRequestDto> {
    return this.change(
      id,
      (row) => {
        this.assertOpen(row);
        this.assertSeen(row, seenAttempts);
        return { attempts: row.attempts + 1, lastAttemptBy: actor.id, lastAttemptAt: new Date() };
      },
      tx,
    );
  }

  /** 창고가 요청을 닫는다. printed 는 종이를 눈으로 본 뒤에만 온다. */
  async finish(
    id: string,
    input: { attempts: number; outcome: 'printed' | 'not_printed' },
    actor: { id: string },
    tx?: DbTx,
  ): Promise<WaybillPrintRequestDto> {
    return this.change(
      id,
      (row) => {
        if (row.outcome === input.outcome) return null;
        this.assertOpen(row);
        this.assertSeen(row, input.attempts);
        if (input.outcome === 'printed' && row.attempts === 0) {
          throw new BadRequestError(`${E.PRINT_REQUEST_NOT_STARTED}: ${id} has not been sent to a printer`);
        }
        return this.closed(input.outcome, actor);
      },
      tx,
    );
  }

  /** CS 가 요청을 거둔다. 창고가 이미 눌렀으면 종이가 나왔을 수 있어 거절한다. */
  async cancel(id: string, actor: { id: string }, tx?: DbTx): Promise<WaybillPrintRequestDto> {
    return this.change(
      id,
      (row) => {
        if (row.outcome === 'canceled') return null;
        this.assertOpen(row);
        if (row.attempts > 0)
          throw new ConflictError(`${E.PRINT_REQUEST_STARTED}: ${id} was already sent to a printer`);
        return this.closed('canceled', actor);
      },
      tx,
    );
  }

  private async existing(trx: DbTx, shipmentId: string, requestKey: string): Promise<PrintRequestView | null> {
    const mine = await this.requests.byKey(trx, requestKey);
    if (mine && mine.shipmentId !== shipmentId) {
      throw new ConflictError(`${E.PRINT_REQUEST_KEY_REUSED}: ${requestKey} belongs to another shipment`);
    }
    return mine ?? this.requests.openOf(trx, shipmentId);
  }

  private closed(outcome: PrintRequestOutcome, actor: { id: string }) {
    return { outcome, closedBy: actor.id, closedAt: new Date() };
  }

  private assertOpen(row: WaybillPrintRequest): void {
    if (row.outcome) throw new ConflictError(`${E.PRINT_REQUEST_CLOSED}: ${row.id} is already ${row.outcome}`);
  }

  private assertSeen(row: WaybillPrintRequest, seen: number): void {
    if (row.attempts !== seen) {
      throw new ConflictError(`${E.PRINT_REQUEST_CHANGED}: ${row.id} attempts ${row.attempts}, seen ${seen}`);
    }
  }

  private async change(
    id: string,
    decide: (row: WaybillPrintRequest) => Parameters<WaybillPrintRequestRepository['update']>[2] | null,
    tx?: DbTx,
  ): Promise<WaybillPrintRequestDto> {
    return this.dbService.run(async (trx) => {
      const row = await this.requests.lock(trx, id);
      if (!row) throw new NotFoundError(`${E.PRINT_REQUEST_NOT_FOUND}: ${id}`);
      const set = decide(row);
      if (set) await this.requests.update(trx, id, set);
      const view = await this.requests.byId(trx, id);
      if (!view) throw new Error(`print request ${id} disappeared while locked`);
      return toDto(view);
    }, tx);
  }
}
