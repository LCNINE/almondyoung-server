import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { lastValueFrom, of, throwError, type Observable } from 'rxjs';
import { OPEN_WITH_RECIPIENT, PiiExport, PiiResponse } from '../decorators/pii-response.decorator';
import { PiiAccessRecord, PiiAccessRecorder } from '../services/pii-access-recorder';
import { PiiMaskingInterceptor, PiiMaskingOptions } from './pii-masking.interceptor';

class Probe {
  @PiiResponse({
    fields: { 'shippingAddress.phone': 'phone', 'shippingAddress.customsCode': 'secret' },
    closedObjects: ['shippingAddress'],
    subjects: [{ path: 'id', type: 'sales_order' }],
  })
  closedDetail(): void {}

  @PiiResponse({
    fields: { 'data[].shippingAddress.phone': 'phone', 'data[].shippingAddress.customsCode': 'secret' },
    closedObjects: ['data[].shippingAddress'],
    subjects: [{ path: 'data[].id', type: 'sales_order' }],
  })
  closedList(): void {}

  @PiiResponse({
    fields: { customerName: 'name', 'shippingAddress.phone': 'phone', deltas: 'redact' },
    subjects: [{ path: 'id', type: 'sales_order' }],
    reveal: true,
  })
  detail(): void {}

  @PiiResponse({ fields: { 'data[].customerName': 'name' }, subjects: [{ path: 'data[].id', type: 'sales_order' }] })
  list(): void {}

  @PiiResponse({
    fields: { 'recipient.name': 'name', 'recipient.phone': 'phone', ordererEmail: 'email' },
    subjects: [{ path: 'id', type: 'shipment' }],
    rawWithByField: {
      'recipient.name': ['customer.pii.read', 'fulfillment.recipient.read'],
      'recipient.phone': ['customer.pii.read', 'fulfillment.recipient.read'],
    },
  })
  shipment(): void {}

  @PiiExport()
  @PiiResponse({ fields: { '[].email': 'email' }, subjects: [{ path: '[].id', type: 'user' }] })
  exportUsers(): void {}

  @PiiResponse({ fields: { email: 'email' }, subjects: [{ param: 'userId', type: 'user' }] })
  profile(): void {}

  @PiiResponse({
    fields: { 'items[].phone': 'phone' },
    subjects: [
      { path: 'items[].userId', type: 'user' },
      { path: 'items[].phone', type: 'sms_conversation', hash: true },
    ],
  })
  conversations(): void {}

  @PiiResponse({
    fields: { 'items[].phone': 'phone' },
    subjects: [
      { path: 'items[].userId', type: 'user' },
      { param: 'id', type: 'notification' },
    ],
  })
  campaign(): void {}

  @PiiResponse({
    fields: { file: 'text' },
    subjects: [{ param: 'id', type: 'almond_design' }],
    rawWith: ['customer.pii.read', 'order.order.read'],
    binary: true,
  })
  designFile(): void {}

  @PiiResponse({
    fields: { data: 'text' },
    subjects: [{ param: 'shipmentId', type: 'shipment' }],
    rawWith: OPEN_WITH_RECIPIENT,
    opaque: true,
  })
  waybillLabel(): void {}

  plain(): void {}
}

const detailBody = () => ({
  id: 'so-1',
  customerName: '홍길동',
  shippingAddress: { phone: '010-1234-5678', city: '서울' },
  deltas: [{ before: { road: '중대로' } }],
  total: 1000,
});

class FakeRecorder extends PiiAccessRecorder {
  readonly records: PiiAccessRecord[] = [];
  fail = false;
  record(entry: PiiAccessRecord): Promise<void> {
    if (this.fail) return Promise.reject(new Error('down'));
    this.records.push(entry);
    return Promise.resolve();
  }
}

interface Setup {
  permissions?: readonly string[] | null;
  revealRequired?: boolean;
  envelope?: PiiMaskingOptions['envelope'];
}

function setup({ permissions = ['customer.pii.read'], revealRequired = false, envelope = 'none' }: Setup = {}) {
  const recorder = new FakeRecorder();
  const cache = { permissionsFor: jest.fn(() => (permissions === null ? null : new Set(permissions))) };
  const options: PiiMaskingOptions = { service: 'core', revealRequired, envelope };
  const interceptor = new PiiMaskingInterceptor(new Reflector(), cache, recorder, options);
  return { interceptor, recorder, cache };
}

interface Call {
  handler: keyof Probe;
  body: unknown;
  user?: { id?: string; userId?: string; sub?: string; login_id?: string; roles: string[] } | null;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  params?: Record<string, string>;
  handle?: () => Observable<unknown>;
}

async function call(
  interceptor: PiiMaskingInterceptor,
  c: Call,
  response = new ServerResponse(new IncomingMessage(new Socket())),
) {
  const request = {
    user: c.user === undefined ? { id: 'staff-1', login_id: 'kim', roles: ['admin'] } : (c.user ?? undefined),
    headers: { 'user-agent': 'jest', 'x-request-id': 'req-1', ...(c.headers ?? {}) },
    query: c.query ?? {},
    params: c.params ?? {},
    method: 'GET',
    ip: '10.0.0.5',
    route: { path: '/sales-orders/:id' },
  };
  const context = new ExecutionContextHost([request, response], Probe, Probe.prototype[c.handler]);
  context.setType('http');
  const body = await lastValueFrom(interceptor.intercept(context, { handle: c.handle ?? (() => of(c.body)) }));
  return { body, headers: response.getHeaders() };
}

describe('PiiMaskingInterceptor', () => {
  it('removes undeclared address keys for raw access and records only declared values', async () => {
    const { interceptor, recorder } = setup();
    const input = {
      id: 'so-1',
      shippingAddress: { phone: '010-1234-5678', customsCode: 'P123456789', extra: 'private' },
    };
    const out = await call(interceptor, { handler: 'closedDetail', body: input });

    expect(out.body).toEqual({
      id: 'so-1',
      shippingAddress: { phone: '010-1234-5678', customsCode: 'P123456789' },
    });
    expect(input.shippingAddress.extra).toBe('private');
    expect(out.headers['x-pii-redacted']).toBe('shippingAddress.*');
    expect(recorder.records).toHaveLength(1);
    expect(recorder.records[0].kinds).toEqual(['phone', 'secret']);
    expect(JSON.stringify(recorder.records[0])).not.toContain('private');
  });

  it('removes undeclared list keys and masks declared values without permission', async () => {
    const { interceptor, recorder } = setup({ permissions: [] });
    const out = await call(interceptor, {
      handler: 'closedList',
      body: {
        data: [
          { id: 'so-1', shippingAddress: { phone: '010-1234-5678', customsCode: 'P123456789', extra: 'private' } },
        ],
      },
    });

    expect(out.body).toEqual({
      data: [{ id: 'so-1', shippingAddress: { phone: '010-****-5678', customsCode: '[가림]' } }],
    });
    expect(out.headers['x-pii-redacted']).toBe('data[].shippingAddress.*');
    expect(recorder.records).toHaveLength(0);
  });

  it('masks declared address values when access recording fails and still removes unknown keys', async () => {
    const { interceptor, recorder } = setup();
    recorder.fail = true;

    const out = await call(interceptor, {
      handler: 'closedDetail',
      body: { id: 'so-1', shippingAddress: { phone: '010-1234-5678', customsCode: 'P123456789', extra: 'private' } },
    });

    expect(out.body).toEqual({
      id: 'so-1',
      shippingAddress: { phone: '010-****-5678', customsCode: '[가림]' },
    });
    expect(out.headers['x-pii-mask-reason']).toBe('record-failed');
  });

  it('passes undeclared routes through untouched', async () => {
    const { interceptor, recorder } = setup({ permissions: [] });
    const input = detailBody();
    const out = await call(interceptor, { handler: 'plain', body: input });
    expect(out.body).toBe(input);
    expect(out.headers['x-pii-masked']).toBeUndefined();
    expect(recorder.records).toHaveLength(0);
  });

  it('returns the identical object to a viewer with permission and records once', async () => {
    const { interceptor, recorder } = setup();
    const input = detailBody();
    const out = await call(interceptor, { handler: 'detail', body: input });
    expect(out.body).toBe(input);
    expect(out.headers['x-pii-masked']).toBe('none');
    expect(recorder.records).toHaveLength(1);
    expect(recorder.records[0]).toMatchObject({
      actorUserId: 'staff-1',
      actorLoginId: 'kim',
      sourceService: 'core',
      method: 'GET',
      route: '/sales-orders/:id',
      action: 'view',
      subjects: [{ type: 'sales_order', id: 'so-1' }],
      subjectCount: 1,
      peerIp: '10.0.0.5',
      userAgent: 'jest',
      requestId: 'req-1',
      reason: null,
    });
    expect([...recorder.records[0].kinds].sort()).toEqual(['name', 'phone', 'redact']);
  });

  it('redacts a serialized nested PII object even for a viewer with raw permission', async () => {
    const { interceptor, recorder } = setup();
    const body = {
      id: 'so-1',
      customerName: '홍길동',
      shippingAddress: JSON.stringify({ phone: '010-1234-5678' }),
      deltas: null,
    };

    const out = await call(interceptor, { handler: 'detail', body });

    expect(out.body).toEqual({ ...body, shippingAddress: null });
    expect(body.shippingAddress).toContain('010-1234-5678');
    expect(out.headers['x-pii-masked']).toBe('redact');
    expect(out.headers['x-pii-redacted']).toBe('shippingAddress');
    expect(out.headers['x-pii-mask-reason']).toBe('malformed-response');
    expect(recorder.records).toHaveLength(1);
  });

  it('redacts a serialized nested PII object without recording raw access', async () => {
    const { interceptor, recorder } = setup({ permissions: [] });
    const body = { id: 'so-1', shippingAddress: JSON.stringify({ phone: '010-1234-5678' }) };

    const out = await call(interceptor, { handler: 'detail', body });

    expect(out.body).toEqual({ id: 'so-1', shippingAddress: null });
    expect(out.headers['x-pii-redacted']).toBe('shippingAddress');
    expect(recorder.records).toHaveLength(0);
  });

  it('masks declared fields for a viewer without permission and sets headers', async () => {
    const { interceptor, recorder } = setup({ permissions: ['order.order.read'] });
    const input = detailBody();
    const out = await call(interceptor, { handler: 'detail', body: input });
    expect(out.body).toEqual({
      id: 'so-1',
      customerName: '홍*동',
      shippingAddress: { phone: '010-****-5678', city: '서울' },
      deltas: null,
      total: 1000,
    });
    expect(input.customerName).toBe('홍길동');
    expect(String(out.headers['x-pii-masked']).split(',').sort()).toEqual(['name', 'phone', 'redact']);
    expect(out.headers['x-pii-mask-reason']).toBe('no-permission');
    expect(out.headers['x-pii-redacted']).toBe('deltas');
    expect(out.headers['x-pii-revealable']).toBeUndefined();
    expect(recorder.records).toHaveLength(0);
  });

  it('reads the user id the shared token strategy sets (userId and sub, no id)', async () => {
    const { interceptor, recorder } = setup();
    const input = detailBody();
    const out = await call(interceptor, {
      handler: 'detail',
      body: input,
      user: { userId: 'staff-9', sub: 'staff-9', roles: ['admin'] },
    });
    expect(out.body).toBe(input);
    expect(recorder.records[0].actorUserId).toBe('staff-9');
  });

  it('masks for a request without a user and does not record', async () => {
    const { interceptor, recorder } = setup();
    const out = await call(interceptor, { handler: 'detail', body: detailBody(), user: null });
    expect(out.body).toMatchObject({ customerName: '홍*동' });
    expect(out.headers['x-pii-mask-reason']).toBe('no-permission');
    expect(recorder.records).toHaveLength(0);
  });

  it('masks with reason unavailable when the permission snapshot is missing', async () => {
    const { interceptor, recorder } = setup({ permissions: null });
    const out = await call(interceptor, { handler: 'detail', body: detailBody() });
    expect(out.body).toMatchObject({ customerName: '홍*동' });
    expect(out.headers['x-pii-mask-reason']).toBe('unavailable');
    expect(recorder.records).toHaveLength(0);
  });

  it('opens recipient fields with the recipient permission only', async () => {
    const { interceptor, recorder } = setup({ permissions: ['fulfillment.recipient.read'] });
    const out = await call(interceptor, {
      handler: 'shipment',
      body: { id: 'sh-1', recipient: { name: '홍길동', phone: '010-1234-5678' }, ordererEmail: 'abcd@x.com' },
    });
    expect(out.body).toEqual({
      id: 'sh-1',
      recipient: { name: '홍길동', phone: '010-1234-5678' },
      ordererEmail: 'ab***@x.com',
    });
    expect(out.headers['x-pii-masked']).toBe('email');
    expect(recorder.records).toHaveLength(1);
    expect([...recorder.records[0].kinds].sort()).toEqual(['name', 'phone']);
  });

  it('masks holders when reveal is required and marks the response revealable', async () => {
    const { interceptor, recorder } = setup({ revealRequired: true });
    const out = await call(interceptor, { handler: 'detail', body: detailBody() });
    expect(out.body).toMatchObject({ customerName: '홍*동' });
    expect(out.headers['x-pii-mask-reason']).toBe('reveal-required');
    expect(out.headers['x-pii-revealable']).toBe('1');
    expect(recorder.records).toHaveLength(0);
  });

  it('opens holders on an explicit reveal of a revealable route and records a reveal', async () => {
    const { interceptor, recorder } = setup({ revealRequired: true });
    const input = detailBody();
    const out = await call(interceptor, { handler: 'detail', body: input, headers: { 'x-pii-reveal': '1' } });
    expect(out.body).toBe(input);
    expect(recorder.records[0].action).toBe('reveal');
  });

  it('ignores a reveal header on a non-revealable route', async () => {
    const { interceptor } = setup({ revealRequired: true });
    const out = await call(interceptor, {
      handler: 'list',
      body: { data: [{ id: 'a', customerName: '홍길동' }] },
      headers: { 'x-pii-reveal': '1' },
    });
    expect(out.body).toEqual({ data: [{ id: 'a', customerName: '홍*동' }] });
  });

  it('ignores a reveal request from a viewer without permission', async () => {
    const { interceptor, recorder } = setup({ permissions: ['order.order.read'], revealRequired: true });
    const out = await call(interceptor, { handler: 'detail', body: detailBody(), headers: { 'x-pii-reveal': '1' } });
    expect(out.body).toMatchObject({ customerName: '홍*동' });
    expect(out.headers['x-pii-mask-reason']).toBe('no-permission');
    expect(recorder.records).toHaveLength(0);
  });

  it('keeps recipient fields open in reveal-required mode for the recipient permission', async () => {
    const { interceptor } = setup({ permissions: ['fulfillment.recipient.read'], revealRequired: true });
    const out = await call(interceptor, {
      handler: 'shipment',
      body: { id: 'sh-1', recipient: { name: '홍길동', phone: '010-1234-5678' }, ordererEmail: null },
    });
    expect(out.body).toEqual({ id: 'sh-1', recipient: { name: '홍길동', phone: '010-1234-5678' }, ordererEmail: null });
  });

  it('records every subject id of a list response up to the cap with the true count', async () => {
    const { interceptor, recorder } = setup();
    const data = Array.from({ length: 1500 }, (_, i) => ({ id: `so-${i}`, customerName: '홍길동' }));
    data.push({ id: 'so-0', customerName: '중복' });
    await call(interceptor, { handler: 'list', body: { data } });
    expect(recorder.records[0].subjects).toHaveLength(1000);
    expect(recorder.records[0].subjectCount).toBe(1500);
  });

  it('keeps every declared subject kind when the cap cuts a long list', async () => {
    const { interceptor, recorder } = setup();
    const items = Array.from({ length: 1500 }, (_, i) => ({ userId: `u-${i}`, phone: '010-1234-5678' }));
    await call(interceptor, { handler: 'campaign', body: { items }, params: { id: 'c-1' } });
    const { subjects, subjectCount } = recorder.records[0];
    expect(subjects).toHaveLength(1000);
    expect(subjects).toContainEqual({ type: 'notification', id: 'c-1' });
    expect(subjectCount).toBe(1501);
  });

  it('does not record when every declared value is empty', async () => {
    const { interceptor, recorder } = setup();
    const out = await call(interceptor, { handler: 'list', body: { data: [{ id: 'a', customerName: null }] } });
    expect(out.headers['x-pii-masked']).toBe('none');
    expect(recorder.records).toHaveLength(0);
  });

  it('masks when recording fails', async () => {
    const { interceptor, recorder } = setup();
    recorder.fail = true;
    const out = await call(interceptor, { handler: 'detail', body: detailBody() });
    expect(out.body).toMatchObject({ customerName: '홍*동', deltas: null });
    expect(out.headers['x-pii-mask-reason']).toBe('record-failed');
  });

  it('stores query keys without values', async () => {
    const { interceptor, recorder } = setup();
    await call(interceptor, { handler: 'detail', body: detailBody(), query: { phone: '01012345678', limit: '20' } });
    expect([...recorder.records[0].queryKeys].sort()).toEqual(['limit', 'phone']);
    expect(JSON.stringify(recorder.records[0])).not.toContain('01012345678');
  });

  it('never puts personal values into the record', async () => {
    const { interceptor, recorder } = setup();
    await call(interceptor, { handler: 'detail', body: detailBody() });
    const text = JSON.stringify(recorder.records[0]);
    expect(text).not.toContain('홍길동');
    expect(text).not.toContain('5678');
  });

  it('requires an export reason only when raw data leaves', async () => {
    const { interceptor } = setup();
    await expect(
      call(interceptor, { handler: 'exportUsers', body: [{ id: 'u1', email: 'abcd@x.com' }] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    const masked = setup({ permissions: [] });
    const out = await call(masked.interceptor, { handler: 'exportUsers', body: [{ id: 'u1', email: 'abcd@x.com' }] });
    expect(out.body).toEqual([{ id: 'u1', email: 'ab***@x.com' }]);
  });

  it('records an export with its reason', async () => {
    const { interceptor, recorder } = setup();
    await call(interceptor, {
      handler: 'exportUsers',
      body: [{ id: 'u1', email: 'abcd@x.com' }],
      headers: { 'x-pii-export-reason': encodeURIComponent('월말 정산 대조') },
    });
    expect(recorder.records[0]).toMatchObject({ action: 'export', reason: '월말 정산 대조' });
  });

  it('takes the subject from a route parameter', async () => {
    const { interceptor, recorder } = setup();
    await call(interceptor, { handler: 'profile', body: { email: 'abcd@x.com' }, params: { userId: 'u-7' } });
    expect(recorder.records[0].subjects).toEqual([{ type: 'user', id: 'u-7' }]);
  });

  it('records a hashed identifier instead of the value for a hashed subject', async () => {
    const { interceptor, recorder } = setup();
    await call(interceptor, { handler: 'conversations', body: { items: [{ userId: null, phone: '01012345678' }] } });
    const [subject] = recorder.records[0].subjects;
    expect(subject.type).toBe('sms_conversation');
    expect(subject.id).toMatch(/^h:[0-9a-f]{16}$/);
    expect(JSON.stringify(recorder.records[0])).not.toContain('01012345678');
  });

  it('warns when raw values leave without any subject identifier', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { interceptor } = setup();
    await call(interceptor, { handler: 'profile', body: { email: 'abcd@x.com' } });
    expect(warn.mock.calls.some(([m]) => String(m).includes('pii_access_without_subject'))).toBe(true);
    warn.mockRestore();
  });

  it('unwraps the success-data envelope before applying paths', async () => {
    const { interceptor } = setup({ permissions: [], envelope: 'success-data' });
    const out = await call(interceptor, {
      handler: 'list',
      body: { success: true, data: { data: [{ id: 'a', customerName: '홍길동' }] } },
    });
    expect(out.body).toEqual({ success: true, data: { data: [{ id: 'a', customerName: '홍*동' }] } });
  });
  describe('binary file body', () => {
    const file = Buffer.from('%PDF-1.7');
    const designFile: Call = { handler: 'designFile', body: file, params: { id: 'd-1' } };

    it('sends the file untouched and records one view per response before it goes out', async () => {
      const { interceptor, recorder } = setup({ permissions: ['order.order.read'] });
      const out = await call(interceptor, designFile);
      expect(out.body).toBe(file);
      expect(recorder.records).toHaveLength(1);
      expect(recorder.records[0]).toMatchObject({
        action: 'view',
        subjects: [{ type: 'almond_design', id: 'd-1' }],
        subjectCount: 1,
        kinds: ['text'],
      });
    });

    it('does not send the file when the access cannot be recorded', async () => {
      const { interceptor, recorder } = setup({ permissions: ['order.order.read'] });
      recorder.fail = true;
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const response = new ServerResponse(new IncomingMessage(new Socket()));
      response.setHeader('content-type', 'application/pdf');
      await expect(call(interceptor, designFile, response)).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(response.getHeader('content-type')).toBeUndefined();
    });

    it('refuses before the handler runs when the viewer cannot receive the original', async () => {
      const { interceptor, recorder } = setup({ permissions: ['marketing.almond_template.read'] });
      await expect(call(interceptor, designFile)).rejects.toBeInstanceOf(ForbiddenException);
      expect(recorder.records).toHaveLength(0);
    });

    it('does not send a non-file body from a route declared as a file', async () => {
      const { interceptor, recorder } = setup({ permissions: ['order.order.read'] });
      await expect(call(interceptor, { ...designFile, body: { name: '홍길동' } })).rejects.toThrow('non-file body');
      expect(recorder.records).toHaveLength(0);
    });

    it('refuses while permission data is not loaded', async () => {
      const { interceptor } = setup({ permissions: null });
      await expect(call(interceptor, designFile)).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  describe('opaque JSON body', () => {
    const label = {
      waybillId: 'w-1',
      trackingNo: '123',
      format: 'zpl',
      data: '^XA^FO10,10^FD주소^FS^XZ',
      pages: 1,
      fingerprint: 'f'.repeat(64),
      revision: 1,
    };
    const request = { handler: 'waybillLabel' as const, body: label, params: { shipmentId: 's-1' } };

    it.each([
      ['zpl', label.data],
      ['bmp', 'Qk0='],
    ])('keeps the %s payload unchanged and records the shipment', async (format, data) => {
      const { interceptor, recorder } = setup({ permissions: ['fulfillment.recipient.read'] });
      const body = { ...label, format, data };

      const out = await call(interceptor, { ...request, body });

      expect(out.body).toBe(body);
      expect(recorder.records).toHaveLength(1);
      expect(recorder.records[0]).toMatchObject({
        subjects: [{ type: 'shipment', id: 's-1' }],
        kinds: ['text'],
      });
    });

    it('refuses a shipment reader before rendering the label', async () => {
      const { interceptor, recorder } = setup({ permissions: ['fulfillment.shipment.read'] });
      const handle = jest.fn(() => of(label));

      await expect(call(interceptor, { ...request, handle })).rejects.toBeInstanceOf(ForbiddenException);

      expect(handle).not.toHaveBeenCalled();
      expect(recorder.records).toHaveLength(0);
    });

    it('refuses before rendering when permissions are unavailable', async () => {
      const { interceptor, recorder } = setup({ permissions: null });
      const handle = jest.fn(() => of(label));

      await expect(call(interceptor, { ...request, handle })).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(handle).not.toHaveBeenCalled();
      expect(recorder.records).toHaveLength(0);
    });

    it('does not return printer data when access logging fails', async () => {
      const { interceptor, recorder } = setup({ permissions: ['fulfillment.recipient.read'] });
      recorder.fail = true;
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      await expect(call(interceptor, request)).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(recorder.records).toHaveLength(0);
    });

    it.each([ConflictException, NotFoundException])(
      'keeps a label error without an access record',
      async (ErrorType) => {
        const { interceptor, recorder } = setup({ permissions: ['fulfillment.recipient.read'] });
        const error = new ErrorType('label unavailable');

        await expect(call(interceptor, { ...request, handle: () => throwError(() => error) })).rejects.toBe(error);

        expect(recorder.records).toHaveLength(0);
      },
    );

    it('handles PII-only access in both reveal modes', async () => {
      const ordinary = setup({ permissions: ['customer.pii.read'] });
      expect((await call(ordinary.interceptor, request)).body).toBe(label);

      const reveal = setup({ permissions: ['customer.pii.read'], revealRequired: true });
      const handle = jest.fn(() => of(label));
      await expect(call(reveal.interceptor, { ...request, handle })).rejects.toBeInstanceOf(ForbiddenException);
      expect(handle).not.toHaveBeenCalled();
      expect(reveal.recorder.records).toHaveLength(0);

      const opened = await call(reveal.interceptor, { ...request, headers: { 'x-pii-reveal': '1' } });
      expect(opened.body).toBe(label);
      expect(reveal.recorder.records[0].action).toBe('reveal');
    });

    it('keeps warehouse recipient access available in reveal-required mode', async () => {
      const { interceptor, recorder } = setup({
        permissions: ['fulfillment.recipient.read'],
        revealRequired: true,
      });

      const out = await call(interceptor, request);

      expect(out.body).toBe(label);
      expect(recorder.records[0].action).toBe('view');
    });

    it('rejects malformed printer payloads before recording', async () => {
      const { interceptor, recorder } = setup({ permissions: ['fulfillment.recipient.read'] });
      await expect(call(interceptor, { ...request, body: { ...label, data: null } })).rejects.toThrow('invalid body');
      expect(recorder.records).toHaveLength(0);
    });
  });
});
