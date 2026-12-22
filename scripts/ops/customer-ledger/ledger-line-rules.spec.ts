import { parseLedgerCsv, planInsert } from './ledger-line-rules';

const HEAD = 'source_line_no,customer_code,order_no,channel,ordered_on,product_name,qty,amount';
const A = 'C-AAAAAAAAAAAA';
const csv = (...rows: string[]) => [HEAD, ...rows].join('\n') + '\n';

describe('parseLedgerCsv', () => {
  it('정상 줄을 읽는다', () => {
    const lines = parseLedgerCsv(csv(`100001,${A},A-1,market,2024-03-05,"테이프 A, 2개입 ""특가""",2,12000`, `100002,${A},A-1,legacy-mall,2024-03-06,글루 B,1,0`));
    expect(lines).toEqual([
      { sourceLineNo: '100001', customerCode: A, orderNo: 'A-1', channel: 'market', orderedOn: '2024-03-05', productName: '테이프 A, 2개입 "특가"', qty: 2, amount: 12000 },
      { sourceLineNo: '100002', customerCode: A, orderNo: 'A-1', channel: 'legacy-mall', orderedOn: '2024-03-06', productName: '글루 B', qty: 1, amount: 0 },
    ]);
  });

  it('칸 안의 줄바꿈을 읽는다', () => {
    expect(parseLedgerCsv(csv(`100001,${A},A-1,market,2024-03-05,"테이프\nA",1,100`))[0].productName).toBe('테이프\nA');
  });

  it('머리글이 다르면 거절한다', () => {
    expect(() => parseLedgerCsv(`${HEAD},phone\n100001,${A},A-1,market,2024-03-05,x,1,1,01000000001\n`)).toThrow(/머리글/);
    expect(() => parseLedgerCsv(`customer_code,source_line_no,order_no,channel,ordered_on,product_name,qty,amount\n`)).toThrow(/머리글/);
  });

  it('고객 코드 모양이 아니면 거절한다', () => {
    expect(() => parseLedgerCsv(csv(`100001,01000000001,A-1,market,2024-03-05,x,1,1`))).toThrow(/2번째 줄/);
    expect(() => parseLedgerCsv(csv(`100001,C-abc,A-1,market,2024-03-05,x,1,1`))).toThrow(/고객 코드/);
  });

  it('채널 mall 은 줄 파일에 올 수 없다', () => {
    expect(() => parseLedgerCsv(csv(`100001,${A},A-1,mall,2024-03-05,x,1,1`))).toThrow(/채널/);
  });

  it('날짜·수량·금액 모양이 아니면 거절한다', () => {
    expect(() => parseLedgerCsv(csv(`100001,${A},A-1,market,2024/03/05,x,1,1`))).toThrow(/날짜/);
    expect(() => parseLedgerCsv(csv(`100001,${A},A-1,market,2024-03-05,x,1.5,1`))).toThrow(/수량/);
    expect(() => parseLedgerCsv(csv(`100001,${A},A-1,market,2024-03-05,x,1,천원`))).toThrow(/금액/);
  });

  it('전화번호처럼 보이는 값이 있으면 거절한다', () => {
    expect(() => parseLedgerCsv(csv(`010-0000-0001,${A},A-1,market,2024-03-05,x,1,1`))).toThrow(/전화번호/);
  });

  it('상품 이름과 주문 번호의 숫자는 전화번호로 보지 않는다', () => {
    expect(parseLedgerCsv(csv(`100001,${A},01012345678,market,2024-03-05,테이프 01012345678,1,1`))).toHaveLength(1);
  });

  it('상품 이름·주문 번호에 하이픈으로 쓴 휴대폰 번호가 있으면 거절한다', () => {
    expect(() => parseLedgerCsv(csv(`100001,${A},A-1,market,2024-03-05,테이프 A 연락처 010-0000-0001,1,1`))).toThrow(/전화번호/);
    expect(() => parseLedgerCsv(csv(`100001,${A},010-0000-0001,market,2024-03-05,x,1,1`))).toThrow(/전화번호/);
  });

  it('파일 안에서 줄 번호가 겹치거나 비면 거절한다', () => {
    expect(() => parseLedgerCsv(csv(`100001,${A},A-1,market,2024-03-05,x,1,1`, `100001,${A},A-2,market,2024-03-05,y,1,1`))).toThrow(/겹친다/);
    expect(() => parseLedgerCsv(csv(`,${A},A-1,market,2024-03-05,x,1,1`))).toThrow(/줄 번호/);
  });

  it('칸 수가 맞지 않으면 거절한다', () => {
    expect(() => parseLedgerCsv(csv(`100001,${A},A-1,market,2024-03-05,x,1`))).toThrow(/칸/);
  });
});

describe('planInsert', () => {
  const lines = parseLedgerCsv(csv(`1,${A},A-1,market,2024-03-05,x,1,1`, `2,${A},A-1,market,2024-03-05,y,1,1`, `3,${A},A-2,market,2024-03-06,z,1,1`));
  const stored = (...nos: string[]) => new Map(lines.filter((l) => nos.includes(l.sourceLineNo)).map((l) => [l.sourceLineNo, { customerCode: l.customerCode, orderNo: l.orderNo }]));

  it('이미 있는 줄은 다시 넣지 않는다', () => {
    const plan = planInsert(lines, stored('1', '3'));
    expect(plan.already).toBe(2);
    expect(plan.fresh.map((l) => l.sourceLineNo)).toEqual(['2']);
    expect(plan.conflicts).toEqual([]);
  });

  it('같은 파일을 두 번 올리면 두 번째는 넣을 것이 없다', () => {
    const first = planInsert(lines, new Map());
    const second = planInsert(lines, stored('1', '2', '3'));
    expect(first.fresh).toHaveLength(3);
    expect(second.fresh).toHaveLength(0);
    expect(second.already).toBe(3);
  });

  it('같은 줄 번호인데 고객 코드가 다르면 어긋난 줄로 가른다 — 다른 대응표로 만든 파일이다', () => {
    const plan = planInsert(lines, new Map([['1', { customerCode: 'C-BBBBBBBBBBBB', orderNo: 'A-1' }]]));
    expect(plan.conflicts.map((l) => l.sourceLineNo)).toEqual(['1']);
    expect(plan.fresh.map((l) => l.sourceLineNo)).toEqual(['2', '3']);
    expect(plan.already).toBe(0);
  });

  it('같은 줄 번호인데 주문 번호가 다르면 어긋난 줄로 가른다 — 줄 번호가 다시 매겨졌다', () => {
    const plan = planInsert(lines, new Map([['3', { customerCode: A, orderNo: 'Z-9' }]]));
    expect(plan.conflicts.map((l) => l.sourceLineNo)).toEqual(['3']);
  });
});
