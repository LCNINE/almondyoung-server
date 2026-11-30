import { Provider } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DbService } from '@app/db';
import { DbTx } from '../../inventory/schema/inventory.schema';
import { DeferredStockAllocation, StockAllocationPort } from '../../inventory/shared/ports/stock-allocation.port';
import { UnifiedReservationService } from '../../inventory/shared/services/unified-reservation.service';
import { StockAllocationSettler } from './allocation-settler';
import { StockAllocationModule } from './stock-allocation.module';

describe('StockAllocationModule', () => {
  it('포트를 내보내고, 포트를 풀면 맞추기 구현이 나온다', async () => {
    const exported = Reflect.getMetadata('exports', StockAllocationModule) as unknown[];
    expect(exported).toEqual(expect.arrayContaining([StockAllocationPort, StockAllocationSettler]));

    // SharedModule(DB 가 필요하다)만 목으로 갈아 끼우고 이 모듈이 직접 선언한 providers 를 그대로 올린다
    const providers = Reflect.getMetadata('providers', StockAllocationModule) as Provider[];
    const moduleRef = await Test.createTestingModule({
      providers: [
        ...providers,
        { provide: DbService, useValue: {} },
        { provide: UnifiedReservationService, useValue: {} },
      ],
    })
      .useMocker(() => ({}))
      .compile();

    expect(moduleRef.get(StockAllocationPort)).toBeInstanceOf(StockAllocationSettler);
    expect(moduleRef.get(StockAllocationPort)).toBe(moduleRef.get(StockAllocationSettler));
  });

  it('settleAfterLedger 는 원장 사유·sellableByCaller·keyLocksHeldByCaller 로 settle 을 부른다', async () => {
    const settler = new StockAllocationSettler({} as never, {} as never);
    const settle = jest.spyOn(settler, 'settle').mockResolvedValue({ changed: [], releasedStrays: 0 });
    const tx = {} as DbTx;
    const keys = [{ warehouseId: 'w', skuId: 's' }];
    await settler.settleAfterLedger(keys, 'evt-1', tx);
    expect(settle).toHaveBeenCalledWith(keys, { kind: 'ledger', eventId: 'evt-1' }, tx, {
      sellableByCaller: true,
      keyLocksHeldByCaller: true,
    });
  });
});

describe('DeferredStockAllocation', () => {
  it('셋 다 아무것도 하지 않고 pinnedQty 는 0', async () => {
    const port: StockAllocationPort = new DeferredStockAllocation();
    const tx = {} as DbTx;
    await expect(port.lockBoxes([{ warehouseId: 'w', skuId: 's', delta: -1 }], tx)).resolves.toBeUndefined();
    await expect(port.pinnedQty({ warehouseId: 'w', skuId: 's' }, tx)).resolves.toBe(0);
    await expect(port.settleAfterLedger([{ warehouseId: 'w', skuId: 's' }], 'e', tx)).resolves.toBeUndefined();
  });
});
