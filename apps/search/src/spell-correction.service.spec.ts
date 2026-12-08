import { SpellCorrectionService } from './spell-correction.service';
import { OpenSearchService } from './opensearch.service';

// 상품명 몇 개로 사전을 만들고, 실제 라이브에서 관찰된 오타를 넣어본다.
function makeService(names: string[]) {
  let called = false;
  const client = {
    search: jest.fn().mockImplementation(() => {
      // 두 번째 호출은 빈 페이지를 줘 스캔을 끝낸다.
      const hits = called ? [] : names.map((name, i) => ({ _source: { name }, sort: [String(i)] }));
      called = true;
      return Promise.resolve({ body: { hits: { hits } } });
    }),
  };
  const openSearch = {
    getClient: () => client,
    getProductsIndex: () => 'test-index',
  } as unknown as OpenSearchService;
  return new SpellCorrectionService(openSearch);
}

const CATALOG = [
  '롤리킹 글루',
  '니치반 스팟 SGS25 테이프',
  '헤나 HENA',
  '퍼마 말라드 Mallard',
  '일자형 네일 클리퍼 손톱깎이',
  '래쉬몬스터 하이드로겔 아이패치',
  '속눈썹 롯드 보관함 30구',
  'TAT After 탯 에프터 허슬 버터 타투 탯 밤 30g / 100g',
  '카레 베이스 컬러',
];

describe('SpellCorrectionService', () => {
  let service: SpellCorrectionService;

  beforeEach(async () => {
    service = makeService(CATALOG);
    await service.buildDictionary();
  });

  it('라이브에서 관찰된 오타를 상품명의 단어로 되돌린다', async () => {
    // "나찌반"↔"니치반"은 자모 편집 거리 2 — 동영님이 지적한 바로 그 케이스다.
    expect(service.suggest('나찌반')).toBe('니치반');
    expect(service.suggest('헨나')).toBe('헤나');
    expect(service.suggest('아이패티')).toBe('아이패치');
  });

  // 한글 입력기는 글자를 조합하다 만 상태로 엔터를 받으면 낱자를 그대로 남긴다.
  // 라이브 90일 로그에 "롤리ㅣㅇ" 20회, "명함콪이" 21회처럼 실제로 쌓여 있었다.
  it('조합하다 만 낱자가 섞여도 되돌린다', () => {
    expect(service.suggest('롤리ㅣㅇ')).toBe('롤리킹');
    expect(service.suggest('롤리킹ㅇ')).toBe('롤리킹');
  });

  // 상품명은 "탯 에프터"로 띄어져 있는데 고객은 "텟에프터"로 붙여 친다.
  it('띄어 쓴 두 단어를 붙여 친 오타도 되돌린다', () => {
    expect(service.suggest('텟에프터')).toBe('탯에프터');
    expect(service.suggest('탯빔')).toBe('탯밤');
  });

  // 한글 발음을 영어로 옮겨 친 검색어. 자판만 안 바꾼 영타(dkdlvocl)와는 다른 문제다.
  it('발음을 영어로 옮겨 친 검색어를 한글로 되돌린다', () => {
    expect(service.suggest('taetbam')).toBe('탯밤');
    expect(service.suggest('tatbam')).toBe('탯밤');
    expect(service.suggest('nichiban')).toBe('니치반');
  });

  it('짧은 영문 약어는 되돌리지 않는다 — 브랜드·규격이 엉뚱한 한글로 끌려가면 안 된다', () => {
    // 라이브 영문 검색어 상위. 4 글자에 거리 1 을 주면 "bare" 가 "카레"(kare)로 끌려갔다.
    expect(service.suggest('led')).toBeNull();
    expect(service.suggest('tat')).toBeNull();
    expect(service.suggest('bare')).toBeNull();
  });

  it('상품명에 그대로 있는 말은 교정하지 않는다', () => {
    expect(service.suggest('니치반')).toBeNull();
    expect(service.suggest('헤나')).toBeNull();
    expect(service.suggest('롯드')).toBeNull();
  });

  it('닮은 말이 없으면 null 을 준다 — 억지로 끌어다 붙이지 않는다', () => {
    expect(service.suggest('습도계')).toBeNull();
    expect(service.suggest('바리깡')).toBeNull();
  });

  it('한 글자 검색어는 교정하지 않는다 — 편집 거리 1 이 곧 다른 글자다', () => {
    expect(service.suggest('헤')).toBeNull();
  });

  it('사전 구축 전에는 조용히 null 을 준다', () => {
    expect(makeService(CATALOG).suggest('나찌반')).toBeNull();
  });

  it('사전 구축이 실패해도 던지지 않는다 — 검색은 교정 없이 계속 간다', async () => {
    const openSearch = {
      getClient: () => ({ search: jest.fn().mockRejectedValue(new Error('opensearch down')) }),
      getProductsIndex: () => 'test-index',
    } as unknown as OpenSearchService;
    const failing = new SpellCorrectionService(openSearch);

    await expect(failing.buildDictionary()).resolves.toBeUndefined();
    expect(failing.suggest('나찌반')).toBeNull();
  });
});

describe('SpellCorrectionService.segment — 붙여 쓴 말을 상품명의 낱말로 띄어 읽는다', () => {
  let service: SpellCorrectionService;

  beforeEach(async () => {
    service = makeService([
      '노몬드 속눈썹 글루 리무버',
      '캐릭터 브러쉬 세트',
      '마이크로 면봉 100p',
      '아이패치',
      '속눈썹 영양제',
    ]);
    await service.buildDictionary();
  });

  it('두 낱말을 붙여 쓴 말을 가른다', () => {
    expect(service.segment('노몬드글루')).toEqual(['노몬드', '글루']);
    expect(service.segment('캐릭터브러쉬')).toEqual(['캐릭터', '브러쉬']);
  });

  it('세 낱말도 가른다', () => {
    expect(service.segment('노몬드속눈썹글루')).toEqual(['노몬드', '속눈썹', '글루']);
  });

  it('조각이 하나라도 상품명에 없는 말이면 가르지 않는다', () => {
    expect(service.segment('노몬드굴루')).toBeNull();
  });

  it('한 글자 조각으로는 가르지 않는다', () => {
    // "면봉" 은 있지만 "면" + "봉" 으로 쪼개질 여지를 주지 않는다.
    expect(service.segment('옥돌판')).toBeNull();
  });

  it('가를 수 없는 한 낱말은 null', () => {
    expect(service.segment('글루')).toBeNull();
    expect(service.segment('아이패치')).toBeNull();
  });

  it('대소문자를 가리지 않는다', () => {
    const upper = makeService(['NUNU 누누 오케이 테이프']);
    return upper.buildDictionary().then(() => {
      expect(upper.segment('누누테이프')).toEqual(['누누', '테이프']);
    });
  });

  it('사전을 만들기 전에는 null', () => {
    expect(makeService(['노몬드 글루']).segment('노몬드글루')).toBeNull();
  });
});

describe('SpellCorrectionService.refreshIfStale — 사전은 부팅 한 번에 매이지 않는다', () => {
  function makeFlaky(names: string[]) {
    let fail = true;
    let page = 0;
    const client = {
      search: jest.fn().mockImplementation(() => {
        if (fail) return Promise.reject(new Error('opensearch down'));
        const hits = page++ % 2 === 0 ? names.map((name, i) => ({ _source: { name }, sort: [String(i)] })) : [];
        return Promise.resolve({ body: { hits: { hits } } });
      }),
    };
    const openSearch = {
      getClient: () => client,
      getProductsIndex: () => 'test-index',
    } as unknown as OpenSearchService;
    return { service: new SpellCorrectionService(openSearch), client, recover: () => (fail = false) };
  }

  it('부팅 때 실패했어도 그 뒤 검색이 다시 만들게 한다', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-08T00:00:00Z'));
    try {
      const { service, recover } = makeFlaky(['노몬드 글루']);
      await service.buildDictionary();
      expect(service.segment('노몬드글루')).toBeNull();

      recover();
      jest.setSystemTime(new Date('2026-12-08T00:02:00Z'));
      await service.refreshIfStale();

      expect(service.segment('노몬드글루')).toEqual(['노몬드', '글루']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('만든 지 얼마 안 됐으면 다시 만들지 않는다', async () => {
    const { service, client, recover } = makeFlaky(['노몬드 글루']);
    recover();
    await service.buildDictionary();
    const calls = client.search.mock.calls.length;

    await service.refreshIfStale();

    expect(client.search.mock.calls.length).toBe(calls);
  });

  it('오래됐으면 다시 만든다 — 그 사이 등록된 상품의 낱말을 읽는다', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-08T00:00:00Z'));
    try {
      const { service, client, recover } = makeFlaky(['노몬드 글루']);
      recover();
      await service.buildDictionary();
      const calls = client.search.mock.calls.length;

      jest.setSystemTime(new Date('2026-12-08T01:00:00Z'));
      await service.refreshIfStale();

      expect(client.search.mock.calls.length).toBeGreaterThan(calls);
    } finally {
      jest.useRealTimers();
    }
  });

  it('만드는 중에 또 부르면 한 번만 만든다', async () => {
    const { service, client, recover } = makeFlaky(['노몬드 글루']);
    recover();

    await Promise.all([service.refreshIfStale(), service.refreshIfStale()]);

    // 한 번 만들 때 조회는 두 번(상품 페이지 + 빈 페이지)이다.
    expect(client.search.mock.calls.length).toBe(2);
  });

  it('실패 직후에는 곧바로 다시 두드리지 않는다', async () => {
    const { service, client } = makeFlaky(['노몬드 글루']);
    await service.refreshIfStale();
    const calls = client.search.mock.calls.length;

    await service.refreshIfStale();

    expect(client.search.mock.calls.length).toBe(calls);
  });
});
