/**
 * 고객 장부 줄 파일의 규칙. 줄 파일은 로컬 도구(local/prepare.py)가 만든 «이름·번호 없는» CSV 다.
 * 여기서 한 번 더 거른다 — 허용 밖의 열이나 전화번호처럼 보이는 값이 있으면 올리지 않는다.
 */
export type LedgerChannel = 'market' | 'legacy-mall';

export type LedgerLine = {
  sourceLineNo: string;
  customerCode: string;
  orderNo: string;
  channel: LedgerChannel;
  orderedOn: string;
  productName: string;
  qty: number;
  amount: number;
};

const HEADER = ['source_line_no', 'customer_code', 'order_no', 'channel', 'ordered_on', 'product_name', 'qty', 'amount'];
const CODE = /^C-[A-Z2-7]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const INTEGER = /^-?\d+$/;
/** 숫자만 추렸을 때 휴대폰 번호 길이·머리인 값. 주문 번호와 상품 이름에는 긴 숫자가 흔해 보지 않는다. */
const PHONE_DIGITS = /^01\d{8,9}$/;
const PHONE_CHECKED = [0, 1, 3, 4, 6, 7];
/** 주문 번호·상품 이름에서는 하이픈으로 쓴 휴대폰 번호만 본다 — 로컬 도구가 놓친 것을 한 번 더 막는다. */
const PHONE_WRITTEN = /01\d-\d{3,4}-\d{4}/;
const TEXT_CHECKED = [2, 5];

function isChannel(value: string): value is LedgerChannel {
  return value === 'market' || value === 'legacy-mall';
}

/** RFC 4180 꼴: 따옴표로 감싼 칸, 칸 안의 쉼표·줄바꿈, `""` 는 따옴표 하나. */
export function splitCsv(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      record.push(cell);
      cell = '';
    } else if (ch === '\n') {
      record.push(cell.endsWith('\r') ? cell.slice(0, -1) : cell);
      records.push(record);
      record = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || record.length > 0) {
    record.push(cell);
    records.push(record);
  }
  return records;
}

export function parseLedgerCsv(text: string): LedgerLine[] {
  const records = splitCsv(text.replace(/^\uFEFF/, ''));
  const header = records[0] ?? [];
  if (header.length !== HEADER.length || header.some((name, i) => name !== HEADER[i])) {
    throw new Error(`머리글이 다르다 — 기대: ${HEADER.join(',')}`);
  }
  const seen = new Set<string>();
  return records.slice(1).map((cells, index) => {
    const fail = (reason: string): never => {
      throw new Error(`${index + 2}번째 줄: ${reason}`);
    };
    if (cells.length !== HEADER.length) fail(`칸이 ${cells.length}개다 (기대 ${HEADER.length})`);
    for (const i of PHONE_CHECKED) {
      if (PHONE_DIGITS.test(cells[i].replace(/\D/g, ''))) fail(`${HEADER[i]} 에 전화번호처럼 보이는 값이 있다`);
    }
    for (const i of TEXT_CHECKED) {
      if (PHONE_WRITTEN.test(cells[i])) fail(`${HEADER[i]} 에 전화번호처럼 보이는 값이 있다`);
    }
    const [sourceLineNo, customerCode, orderNo, channel, orderedOn, productName, qty, amount] = cells;
    if (sourceLineNo === '') fail('줄 번호가 비었다');
    if (seen.has(sourceLineNo)) fail(`줄 번호 ${sourceLineNo} 이(가) 파일 안에서 겹친다`);
    seen.add(sourceLineNo);
    if (!CODE.test(customerCode)) fail('고객 코드 모양이 아니다');
    if (!isChannel(channel)) return fail(`채널 ${channel} 은(는) 줄 파일에 올 수 없다 (market · legacy-mall)`);
    if (!DATE.test(orderedOn)) fail('날짜 모양이 아니다 (YYYY-MM-DD)');
    if (!INTEGER.test(qty)) fail('수량이 정수가 아니다');
    if (!INTEGER.test(amount)) fail('금액이 정수가 아니다');
    return { sourceLineNo, customerCode, orderNo, channel, orderedOn, productName, qty: Number(qty), amount: Number(amount) };
  });
}

export type StoredLine = { customerCode: string; orderNo: string };

/**
 * 파일의 줄을 «새 줄 / 이미 있는 줄 / 어긋난 줄» 로 가른다.
 * 줄 번호가 같은데 고객 코드나 주문 번호가 다르면 어긋난 줄이다 — 다른 대응표(다른 비밀 키)로 만든 파일이거나
 * 원본 줄 번호가 다시 매겨진 것이다. 그대로 실으면 같은 사람이 둘로 갈리므로 부르는 쪽이 싣기를 거절한다.
 */
export function planInsert(
  lines: LedgerLine[],
  existing: ReadonlyMap<string, StoredLine>,
): { fresh: LedgerLine[]; already: number; conflicts: LedgerLine[] } {
  const fresh: LedgerLine[] = [];
  const conflicts: LedgerLine[] = [];
  let already = 0;
  for (const line of lines) {
    const stored = existing.get(line.sourceLineNo);
    if (!stored) fresh.push(line);
    else if (stored.customerCode !== line.customerCode || stored.orderNo !== line.orderNo) conflicts.push(line);
    else already += 1;
  }
  return { fresh, already, conflicts };
}
