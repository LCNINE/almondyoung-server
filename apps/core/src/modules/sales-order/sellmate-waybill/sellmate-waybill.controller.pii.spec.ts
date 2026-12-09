import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { lastValueFrom, of } from 'rxjs';
import { PiiAccessRecord, PiiAccessRecorder, PiiMaskingInterceptor } from '@app/authorization';
import { SellmateWaybillController } from './sellmate-waybill.controller';

class FakeRecorder extends PiiAccessRecorder {
  readonly records: PiiAccessRecord[] = [];
  async record(entry: PiiAccessRecord): Promise<void> {
    this.records.push(entry);
  }
}

const correction = (over: Record<string, unknown> = {}) => ({
  id: 'c-1',
  kind: 'reassign',
  waybillId: 'w-1',
  newWaybillId: null,
  fromSalesOrderId: 'so-from',
  toSalesOrderId: 'so-to',
  fromCarrier: 'HANJIN',
  fromTrackingNo: '537995363920',
  toCarrier: null,
  toTrackingNo: null,
  reason: '받는 분 010-1234-5678 요청으로 옮김',
  actorName: '담당자',
  createdAt: '2026-12-09T00:00:00.000Z',
  ...over,
});

function setup(permissions: readonly string[]) {
  const recorder = new FakeRecorder();
  const cache = { permissionsFor: jest.fn(() => new Set(permissions)) };
  const interceptor = new PiiMaskingInterceptor(new Reflector(), cache, recorder, {
    service: 'core',
    revealRequired: false,
    envelope: 'none',
  });
  return { interceptor, recorder };
}

async function call(
  interceptor: PiiMaskingInterceptor,
  handler: 'getCorrection' | 'listForOrder',
  body: unknown,
  params: Record<string, string>,
) {
  const request = {
    user: { id: 'staff-1', login_id: 'kim', roles: ['admin'] },
    headers: { 'user-agent': 'jest', 'x-request-id': 'req-1' },
    query: {},
    params,
    method: 'GET',
    ip: '10.0.0.5',
    route: { path: `/sellmate-waybills/${handler}` },
  };
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  const context = new ExecutionContextHost(
    [request, response],
    SellmateWaybillController,
    SellmateWaybillController.prototype[handler],
  );
  context.setType('http');
  return lastValueFrom(interceptor.intercept(context, { handle: () => of(body) }));
}

describe('셀메이트 송장 정정 조회의 개인정보 가림', () => {
  describe('정정 한 건', () => {
    it('원문 권한이 없으면 사유를 가리고, 번호·담당자는 그대로 둔다', async () => {
      const { interceptor, recorder } = setup(['order.order.read']);
      const out = await call(interceptor, 'getCorrection', correction(), { correctionId: 'c-1' });

      expect(out).toMatchObject({ reason: '[가림]', fromTrackingNo: '537995363920', actorName: '담당자' });
      expect(recorder.records).toHaveLength(0);
    });

    it('원문을 받으면 원 주문·받은 주문 양쪽으로 접속기록을 남긴다', async () => {
      const { interceptor, recorder } = setup(['order.order.read', 'customer.pii.read']);
      const out = await call(interceptor, 'getCorrection', correction(), { correctionId: 'c-1' });

      expect(out).toMatchObject({ reason: '받는 분 010-1234-5678 요청으로 옮김' });
      expect(recorder.records).toHaveLength(1);
      expect(recorder.records[0].subjects).toEqual(
        expect.arrayContaining([
          { type: 'sales_order', id: 'so-from' },
          { type: 'sales_order', id: 'so-to' },
        ]),
      );
    });
  });

  describe('주문의 업로드 송장과 정정 이력', () => {
    const body = () => ({
      waybills: [{ id: 'w-1', carrier: 'HANJIN', trackingNo: '537995363920', createdAt: 'x', voidedAt: null }],
      corrections: [correction(), correction({ id: 'c-2', kind: 'void', toSalesOrderId: null, reason: '오타' })],
    });

    it('원문 권한이 없으면 이력의 사유를 모두 가린다', async () => {
      const { interceptor } = setup(['order.order.read']);
      const out = (await call(interceptor, 'listForOrder', body(), { salesOrderId: 'so-from' })) as ReturnType<typeof body>;

      expect(out.corrections.map((row) => row.reason)).toEqual(['[가림]', '[가림]']);
      expect(out.waybills[0].trackingNo).toBe('537995363920');
    });

    it('원문을 받으면 조회한 주문과 이력에 걸린 다른 주문까지 접속기록에 남긴다', async () => {
      const { interceptor, recorder } = setup(['order.order.read', 'customer.pii.read']);
      await call(interceptor, 'listForOrder', body(), { salesOrderId: 'so-from' });

      expect(recorder.records).toHaveLength(1);
      expect(recorder.records[0].subjects).toEqual(
        expect.arrayContaining([
          { type: 'sales_order', id: 'so-from' },
          { type: 'sales_order', id: 'so-to' },
        ]),
      );
    });
  });
});
