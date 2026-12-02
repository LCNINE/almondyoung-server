import { ConfigService } from '@nestjs/config';
import { UpstreamUnavailableError } from '@app/shared';
import { outboundTenantForTesting } from '@app/tenancy';
import { CorePrintCatalogClient } from './core-print-catalog.client';

const ID = '11111111-1111-4111-8111-111111111111';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('CorePrintCatalogClient', () => {
  const config = new ConfigService({ CORE_SERVICE_URL: 'http://core.local/', CORE_INTERNAL_KEY: 'k' });
  let fetchSpy: jest.SpiedFunction<typeof fetch>;

  beforeEach(() => {
    fetchSpy = jest.spyOn(global, 'fetch');
  });
  afterEach(() => fetchSpy.mockRestore());

  it('reads the claimed master with the core internal key', async () => {
    fetchSpy.mockResolvedValue(jsonResponse(200, { masterId: 'm-1' }));

    await expect(
      new CorePrintCatalogClient(config, outboundTenantForTesting(undefined)).claimedMaster(ID),
    ).resolves.toBe('m-1');
    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(url).toBe(`http://core.local/internal/print-catalog/templates/${ID}/master`);
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer k');
  });

  it('returns null when the template was never published', async () => {
    fetchSpy.mockResolvedValue(jsonResponse(200, { masterId: null }));

    await expect(
      new CorePrintCatalogClient(config, outboundTenantForTesting(undefined)).claimedMaster(ID),
    ).resolves.toBeNull();
  });

  it('turns a non-2xx response into an upstream error', async () => {
    fetchSpy.mockResolvedValue(jsonResponse(500, {}));

    await expect(
      new CorePrintCatalogClient(config, outboundTenantForTesting(undefined)).claimedMaster(ID),
    ).rejects.toBeInstanceOf(UpstreamUnavailableError);
  });

  it('refuses when CORE_SERVICE_URL or CORE_INTERNAL_KEY is missing', async () => {
    await expect(
      new CorePrintCatalogClient(new ConfigService({}), outboundTenantForTesting(undefined)).claimedMaster(ID),
    ).rejects.toThrow('CORE_SERVICE_URL');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
