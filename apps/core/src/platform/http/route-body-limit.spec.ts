import Fastify from 'fastify';
import {
  BULK_MATCHING_BODY_LIMIT,
  INBOUND_SHIPMENT_UPLOAD_BODY_LIMIT,
  raiseBodyLimitForBulkMatching,
  raiseBodyLimitForInboundShipmentUpload,
} from './route-body-limit';

describe('raiseBodyLimitForInboundShipmentUpload', () => {
  it('accepts a >1 MiB body on the upload route only', async () => {
    const app = Fastify();
    raiseBodyLimitForInboundShipmentUpload(app);
    app.post('/inventory/inbound-shipments', () => ({ ok: true }));
    app.post('/other', () => ({ ok: true }));
    const payload = JSON.stringify({ pad: 'x'.repeat(1_500_000) });
    const headers = { 'content-type': 'application/json' };

    expect(
      (await app.inject({ method: 'POST', url: '/inventory/inbound-shipments', payload, headers })).statusCode,
    ).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/other', payload, headers })).statusCode).toBe(413);
    expect(INBOUND_SHIPMENT_UPLOAD_BODY_LIMIT).toBe(4 * 1024 * 1024);
  });
});

describe('raiseBodyLimitForBulkMatching', () => {
  it('accepts up to 2 MiB on PUT /matchings/variants/bulk only', async () => {
    const app = Fastify();
    raiseBodyLimitForBulkMatching(app);
    app.put('/matchings/variants/bulk', () => ({ ok: true }));
    app.post('/matchings/variants/bulk', () => ({ ok: true }));
    app.put('/matchings/:variantId', () => ({ ok: true }));
    const headers = { 'content-type': 'application/json' };
    const payload = JSON.stringify({ pad: 'x'.repeat(1_500_000) });
    const tooLarge = JSON.stringify({ pad: 'x'.repeat(BULK_MATCHING_BODY_LIMIT) });

    const put = (url: string, body: string) => app.inject({ method: 'PUT', url, payload: body, headers });

    expect((await put('/matchings/variants/bulk', payload)).statusCode).toBe(200);
    expect((await put('/matchings/variants/bulk', tooLarge)).statusCode).toBe(413);
    expect((await put('/matchings/abc', payload)).statusCode).toBe(413);
    expect((await app.inject({ method: 'POST', url: '/matchings/variants/bulk', payload, headers })).statusCode).toBe(
      413,
    );
    expect(BULK_MATCHING_BODY_LIMIT).toBe(2 * 1024 * 1024);
  });
});
