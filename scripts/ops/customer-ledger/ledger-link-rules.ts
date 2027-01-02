/**
 * 짝 파일(`links.csv`)의 규칙. 짝 파일은 로컬 도구(local/link_members.py)가 만든 «고객 코드 ↔ 회원 id» CSV 다 — 이름·번호는 없다.
 * 여기서 한 번 더 거른다 — 허용 밖의 열이나 모양이 다른 값이 있으면 올리지 않는다.
 */
import { splitCsv } from './ledger-line-rules';

export type LedgerLink = { customerCode: string; userId: string };

/** 한 번호(한 코드)를 이만큼 이상의 계정이 쓰면 한 고객으로 보지 않는다 — 로컬 도구가 이미 뺀다. */
export const SHARED_LIMIT = 4;

const HEADER = ['customer_code', 'user_id'];
const CODE = /^C-[A-Z2-7]{12}$/;
/** 회원 id 는 Postgres 의 `id::text` 그대로다 — 소문자 UUID. 뷰가 글자로 비교하므로 대문자는 받지 않는다. */
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 틀린 줄은 줄 번호와 이유만 알린다 — 값은 싣지 않는다(잘못 든 번호가 화면에 찍히지 않게). */
export function parseLinksCsv(text: string): LedgerLink[] {
  const records = splitCsv(text.replace(/^\uFEFF/, ''));
  const header = records[0] ?? [];
  if (header.length !== HEADER.length || header.some((name, i) => name !== HEADER[i])) {
    throw new Error(`머리글이 다르다 — 기대: ${HEADER.join(',')}`);
  }
  const seen = new Set<string>();
  const members = new Map<string, number>();
  return records.slice(1).map((cells, index) => {
    const fail = (reason: string): never => {
      throw new Error(`${index + 2}번째 줄: ${reason}`);
    };
    if (cells.length !== HEADER.length) fail(`칸이 ${cells.length}개다 (기대 ${HEADER.length})`);
    const [customerCode, userId] = cells;
    if (!CODE.test(customerCode)) fail('고객 코드 모양이 아니다');
    if (!USER_ID.test(userId)) fail('회원 id 모양이 아니다 (소문자 UUID)');
    if (seen.has(userId)) fail('회원 id 가 파일 안에서 겹친다');
    seen.add(userId);
    const count = (members.get(customerCode) ?? 0) + 1;
    if (count >= SHARED_LIMIT) fail(`한 고객 코드에 회원이 ${SHARED_LIMIT} 이상이다`);
    members.set(customerCode, count);
    return { customerCode, userId };
  });
}

/**
 * 파일의 짝을 «새 짝 / 그대로인 짝 / 코드가 바뀌는 짝» 으로 가른다. existing: 회원 id → 지금 코드.
 * 코드가 바뀌는 짝은 회원이 번호를 바꾼 것이다 — 몇 건이면 정상이고, 대부분이면 다른 대응표다(`wrongVaultReason`).
 */
export function planLinks(
  links: LedgerLink[],
  existing: ReadonlyMap<string, string>,
): { fresh: LedgerLink[]; same: number; moved: LedgerLink[] } {
  const fresh: LedgerLink[] = [];
  const moved: LedgerLink[] = [];
  let same = 0;
  for (const link of links) {
    const stored = existing.get(link.userId);
    if (stored === undefined) fresh.push(link);
    else if (stored !== link.customerCode) moved.push(link);
    else same += 1;
  }
  return { fresh, same, moved };
}

/** 이만큼은 되어야 «우연» 이 아니다 — 회원 몇 명뿐인 파일은 과거 줄과 하나도 안 겹칠 수 있다. */
const ENOUGH = 100;

/**
 * 다른 대응표(다른 비밀 키)로 만든 파일이면 이유를, 아니면 null.
 * 그런 파일을 올리면 모든 회원이 엉뚱한 고객에 붙는다 — 부르는 쪽이 조회만이어도 실패로 끝낸다.
 * codesWithLines: 파일의 코드 가운데 과거 줄(`ledger_import_lines`)이 있는 코드 수.
 */
export function wrongVaultReason(input: { links: number; codesWithLines: number; same: number; moved: number }): string | null {
  if (input.links >= ENOUGH && input.codesWithLines === 0) {
    return '과거 줄에 있는 코드가 하나도 없다 — 과거 줄을 만든 대응표와 다른 대응표로 만든 파일이다';
  }
  if (input.moved >= ENOUGH && input.moved > input.same) {
    return '이미 올린 짝의 코드가 대부분 바뀐다 — 앞서 올린 짝과 다른 대응표로 만든 파일이다';
  }
  return null;
}
