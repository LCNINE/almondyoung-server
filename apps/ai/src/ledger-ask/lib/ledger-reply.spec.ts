import { parseLedgerReply } from './ledger-reply';

describe('parseLedgerReply', () => {
  const spec = { entity: 'customer', values: [{ name: 'total', expr: 'sum(amount)' }], shape: 'number' };
  const json = JSON.stringify(spec);

  it('JSON 객체 하나면 명세다', () => {
    expect(parseLedgerReply(json)).toEqual({ kind: 'spec', spec });
  });

  it('코드 울타리로 싸여도 명세를 읽는다', () => {
    expect(parseLedgerReply('```json\n' + JSON.stringify(spec, null, 2) + '\n```')).toEqual({ kind: 'spec', spec });
  });

  it('앞뒤에 글이 붙어도 첫 { 부터 마지막 } 까지를 읽는다', () => {
    expect(parseLedgerReply(`이렇게 읽었습니다.\n${json}\n확인해 주세요.`)).toEqual({ kind: 'spec', spec });
  });

  it('식 안의 {today} 는 객체의 경계로 보지 않는다', () => {
    const withToday = { ...spec, filter: "max(ordered_on) < {today} - interval '3 months'" };
    expect(parseLedgerReply(`답: ${JSON.stringify(withToday)}`)).toEqual({ kind: 'spec', spec: withToday });
  });

  it('{"cannot": 이유} 는 못 담음이다', () => {
    expect(parseLedgerReply('{"cannot":"상품이 대상인 질문"}')).toEqual({
      kind: 'cannot',
      reason: '상품이 대상인 질문',
    });
  });

  it('cannot 이유의 앞뒤 빈칸은 뗀다', () => {
    expect(parseLedgerReply('{"cannot":"  장부 밖 자료  "}')).toEqual({ kind: 'cannot', reason: '장부 밖 자료' });
  });

  it.each([
    ['빈 글자', '{"cannot":""}'],
    ['빈칸뿐', '{"cannot":"   "}'],
    ['수', '{"cannot":1}'],
    ['null', '{"cannot":null}'],
    ['객체', '{"cannot":{"reason":"x"}}'],
  ])('cannot 이 %s 이면 못 읽음이다', (_label, text) => {
    expect(parseLedgerReply(text)).toEqual({ kind: 'unreadable' });
  });

  it.each([
    ['빈 글', ''],
    ['빈칸뿐', '  \n '],
    ['JSON 아님', '이 질문은 담을 수 없습니다'],
    ['닫히지 않은 객체', '{"entity":"customer"'],
    ['깨진 JSON', '{entity: customer}'],
    ['배열', '[{"entity":"customer"}]'],
    ['글자 하나', '"customer"'],
    ['수', '42'],
    ['null', 'null'],
    ['} 가 { 보다 앞', '} 그리고 {'],
  ])('%s 는 못 읽음이다(던지지 않는다)', (_label, text) => {
    expect(parseLedgerReply(text)).toEqual({ kind: 'unreadable' });
  });
});
