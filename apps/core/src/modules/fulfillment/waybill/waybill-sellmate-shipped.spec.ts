import { WaybillManager } from './waybill.manager';

const recipient = { recipientName: '테스트', phone: '01000000000', postalCode: '00000', roadAddress: '테스트 주소' };
const actor = { id: 'a', roles: [] };

function chain(result: unknown[]) {
  const node: Record<string, unknown> = {};
  for (const method of ['select', 'from', 'where', 'limit', 'for']) node[method] = jest.fn(() => node);
  node.then = (resolve: (rows: unknown[]) => unknown) => Promise.resolve(result).then(resolve);
  return node;
}

function makeManager(facts: { shippedBox: boolean; sellmateNumber: boolean }) {
  const trx = chain([{ id: 'sh-1' }]);
  const reader = {
    loadIssueContext: jest.fn().mockResolvedValue({
      status: 'planned',
      manifestVersion: 1,
      recipientSnapshot: recipient,
      lines: [],
      entrancePassword: null,
      profileSender: null,
    }),
    isSellmateShippedBox: jest.fn().mockResolvedValue(facts.shippedBox),
    isSellmateTrackingNo: jest.fn().mockResolvedValue(facts.sellmateNumber),
    getActiveWaybill: jest.fn().mockResolvedValue(null),
    recipientHashOf: () => 'hash',
  };
  const repo = { insertPending: jest.fn(), insertManualRegistered: jest.fn() };
  const machine = { drive: jest.fn() };
  const commands = { execute: jest.fn((_req: unknown, handler: (t: unknown) => unknown) => handler(trx)) };
  const registry = { get: () => ({ isConfigured: () => true }) };
  const dbService = { run: (fn: (t: unknown) => unknown) => fn(trx) };
  const manager = new WaybillManager(
    reader as never,
    repo as never,
    machine as never,
    registry as never,
    commands as never,
    {} as never,
    dbService as never,
    {} as never,
  );
  return { manager, reader, repo, machine };
}

describe('셀메이트 송장이 올라간 주문의 상자', () => {
  it('새 발급은 활성 송장을 보기 전에 거절하고 대기 행도 한진 호출도 만들지 않는다', async () => {
    const { manager, reader, repo, machine } = makeManager({ shippedBox: true, sellmateNumber: false });

    await expect(
      manager.issueForShipment('sh-1', { carrier: 'HANJIN', expectedManifestVersion: 1 }, 'k', actor),
    ).rejects.toThrow('WAYBILL_EXTERNAL_SHIPPED');
    expect(reader.getActiveWaybill).not.toHaveBeenCalled();
    expect(repo.insertPending).not.toHaveBeenCalled();
    expect(machine.drive).not.toHaveBeenCalled();
  });

  it('수기 등록도 거절한다', async () => {
    const { manager, repo } = makeManager({ shippedBox: true, sellmateNumber: false });

    await expect(
      manager.registerManual(
        'sh-1',
        { carrier: 'HANJIN', trackingNo: '537995363920', expectedManifestVersion: 1 },
        'k',
        actor,
      ),
    ).rejects.toThrow('WAYBILL_EXTERNAL_SHIPPED');
    expect(repo.insertManualRegistered).not.toHaveBeenCalled();
  });

  it('다른 주문이라도 셀메이트로 올라간 번호는 수기 등록하지 않는다', async () => {
    const { manager, reader, repo } = makeManager({ shippedBox: false, sellmateNumber: true });

    await expect(
      manager.registerManual(
        'sh-1',
        { carrier: 'HANJIN', trackingNo: ' 5379-9536-3920 ', expectedManifestVersion: 1 },
        'k',
        actor,
      ),
    ).rejects.toThrow('WAYBILL_TRACKING_EXISTS');
    expect(reader.isSellmateTrackingNo).toHaveBeenCalledWith(expect.anything(), '5379-9536-3920');
    expect(repo.insertManualRegistered).not.toHaveBeenCalled();
  });
});
