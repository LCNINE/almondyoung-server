import { receivingWarehouseRejection, ReceivingWarehouseFacts } from './customer-return-receiving-warehouse';

describe('receivingWarehouseRejection', () => {
  const OTHER = '이 반품은 다른 창고로 받기로 되어 있습니다.';
  const undecided = { warehouseId: null, destinationWarehouseId: null };
  const fromWarehouse: ReceivingWarehouseFacts = {
    supplierBox: false,
    supplierDelivered: false,
    warehouseDelivered: true,
    deliveringWarehouseIds: ['w1', 'w2'],
  };
  const fromSupplier: ReceivingWarehouseFacts = {
    supplierBox: true,
    supplierDelivered: true,
    warehouseDelivered: false,
    deliveringWarehouseIds: [],
  };
  const mixed: ReceivingWarehouseFacts = { ...fromSupplier, warehouseDelivered: true, deliveringWarehouseIds: ['w1'] };

  it('창고 배송이면 배송완료한 창고만 받는다', () => {
    expect(receivingWarehouseRejection(undecided, fromWarehouse, 'w1')).toBeNull();
    expect(receivingWarehouseRejection(undecided, fromWarehouse, 'w2')).toBeNull();
    expect(receivingWarehouseRejection(undecided, fromWarehouse, 'w3')).toBe(OTHER);
  });

  it('대문자가 섞인 창고 id 도 배송완료한 창고로 받는다', () => {
    const facts = { ...fromWarehouse, deliveringWarehouseIds: ['a1b2c3d4-0000-4000-8000-00000000abcd'] };

    expect(receivingWarehouseRejection(undecided, facts, 'A1B2c3d4-0000-4000-8000-00000000ABCD')).toBeNull();
  });

  it('대문자가 섞인 창고 id 도 정한 목적지·첫 도착 창고와 같게 본다', () => {
    const id = 'a1b2c3d4-0000-4000-8000-00000000abcd';
    const upper = id.toUpperCase();

    expect(
      receivingWarehouseRejection({ warehouseId: id, destinationWarehouseId: id }, fromSupplier, upper),
    ).toBeNull();
  });

  it('배송완료한 상자가 없으면 어느 창고도 받지 못한다', () => {
    const facts = { ...fromWarehouse, warehouseDelivered: false, deliveringWarehouseIds: [] };

    expect(receivingWarehouseRejection(undecided, facts, 'w1')).toBe('배송을 확인한 뒤 반품 도착을 등록해 주세요.');
  });

  it('이미 도착한 창고가 있으면 그 창고만 받는다', () => {
    const arrived = { ...undecided, warehouseId: 'w1' };

    expect(receivingWarehouseRejection(arrived, fromWarehouse, 'w1')).toBeNull();
    expect(receivingWarehouseRejection(arrived, fromWarehouse, 'w2')).toBe(OTHER);
  });

  it('공급처 배송이면 정한 목적지만 받고, 목적지가 없거나 배송 확인 전이면 받지 못한다', () => {
    const decided = { ...undecided, destinationWarehouseId: 'w1' };

    expect(receivingWarehouseRejection(decided, fromSupplier, 'w1')).toBeNull();
    expect(receivingWarehouseRejection(decided, fromSupplier, 'w2')).toBe(OTHER);
    expect(receivingWarehouseRejection(undecided, fromSupplier, 'w1')).toBe('반품 목적지를 먼저 정해 주세요.');
    expect(receivingWarehouseRejection(decided, { ...fromSupplier, supplierDelivered: false }, 'w1')).toBe(
      '공급처 배송을 확인한 뒤 반품 도착을 등록해 주세요.',
    );
  });

  it('혼합이면 목적지이면서 배송완료한 창고일 때만 받는다', () => {
    expect(receivingWarehouseRejection({ ...undecided, destinationWarehouseId: 'w1' }, mixed, 'w1')).toBeNull();
    expect(receivingWarehouseRejection({ ...undecided, destinationWarehouseId: 'w2' }, mixed, 'w2')).toBe(OTHER);
    expect(receivingWarehouseRejection({ ...undecided, destinationWarehouseId: 'w2' }, mixed, 'w1')).toBe(OTHER);
  });
});
