import { ServiceUnavailableError, UpstreamUnavailableError } from '@app/shared';
import { CustomerRosterClient } from './customer-roster.client';

const config = (values: Record<string, string | undefined>) => ({ get: (key: string) => values[key] });
const entry = { userId: 'u1', loginId: 'alpha', username: '김하나', phoneNumber: null, marketingConsent: true };
const outboundTenant = { headers: () => ({ 'x-tenant-id': 'acme' }) };

describe('CustomerRosterClient', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('calls the internal roster route with the service key and the tenant header every time', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ success: true, data: [entry] }) });
    global.fetch = fetchMock as never;
    const client = new CustomerRosterClient(
      config({ USER_SERVICE_URL: 'http://user.local/', USER_SERVICE_INTERNAL_KEY: 'key' }) as never,
      outboundTenant as never,
    );

    await client.fetchRoster();
    await expect(client.fetchRoster()).resolves.toEqual([entry]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://user.local/users/internal/customer-roster',
      expect.objectContaining({ headers: expect.objectContaining({ authorization: 'Bearer key', 'x-tenant-id': 'acme' }) }),
    );
  });

  it('answers 503 when user-service is not configured', async () => {
    const client = new CustomerRosterClient(config({}) as never, outboundTenant as never);

    await expect(client.fetchRoster()).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it('answers 502 when the body is not wrapped in the user-service success envelope', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve([]) }) as never;
    const client = new CustomerRosterClient(
      config({ USER_SERVICE_URL: 'http://user.local', USER_SERVICE_INTERNAL_KEY: 'key' }) as never,
      outboundTenant as never,
    );

    await expect(client.fetchRoster()).rejects.toBeInstanceOf(UpstreamUnavailableError);
  });

  it('answers 502 when the roster body has an unexpected shape', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ success: true, data: [{ userId: 'u1' }] }) }) as never;
    const client = new CustomerRosterClient(
      config({ USER_SERVICE_URL: 'http://user.local', USER_SERVICE_INTERNAL_KEY: 'key' }) as never,
      outboundTenant as never,
    );

    await expect(client.fetchRoster()).rejects.toBeInstanceOf(UpstreamUnavailableError);
  });

  it('answers 502 when user-service refuses', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 403 }) as never;
    const client = new CustomerRosterClient(
      config({ USER_SERVICE_URL: 'http://user.local', USER_SERVICE_INTERNAL_KEY: 'key' }) as never,
      outboundTenant as never,
    );

    await expect(client.fetchRoster()).rejects.toBeInstanceOf(UpstreamUnavailableError);
  });
});
