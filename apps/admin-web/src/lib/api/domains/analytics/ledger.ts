import { client } from '@/lib/api/client';
import { ANALYTICS_SERVICE_BASE_URL } from '@/const/api-const';

export type LedgerScalar = number | string | null;
/** 격자·추이의 기간 단위: 연 · 분기 · 월 */
export type LedgerZoom = 'y' | 'q' | 'm';
/** 고른 묶음 — 답의 묶음이 준 값 그대로(수일 수도 글자일 수도 있다). */
export type LedgerBin = number | string;

/** 화면이 읽는 칸만 적는다. 나머지 칸은 그대로 서버에 되돌려 보낸다 — 화면은 명세를 고치지 않는다. */
export type LedgerSpecView = Record<string, unknown> & {
  title?: string;
  /** «이렇게 읽었습니다» — [이름, 글] */
  reading?: [label: string, text: string][];
  caveats?: string[];
  shape: 'number' | 'bars' | 'trend' | 'grid';
  product_pattern?: string;
  trend?: { value: 'amount' | 'customers' | 'orders' };
};

export interface LedgerExample {
  id: string;
  question: string;
  spec: LedgerSpecView;
}

export interface LedgerMeasure {
  name: string;
  label: string;
  unit?: string;
  money?: boolean;
}

export interface LedgerGroup {
  bin: LedgerBin;
  label: string;
  values: LedgerScalar[];
}

export interface LedgerColumn {
  name: string;
  label: string;
  money?: boolean;
}

export interface LedgerRow {
  /** 고객 키 — `C-…` 코드나 `u:` 를 붙인 회원 id. 이름·연락처는 오지 않는다. */
  key: string;
  cols: LedgerScalar[];
}

export interface LedgerResult {
  /** 한국 날짜 'YYYY-MM-DD' */
  today: string;
  measures: LedgerMeasure[];
  /** 묶음이 없으면 measures 순서의 값, 있으면 묶음마다 한 줄 */
  answer: LedgerScalar[] | LedgerGroup[];
  /** 근거 고객 수 */
  total: number;
  columns: LedgerColumn[];
  /** 근거 고객 위 300 */
  rows: LedgerRow[];
  /** [고객 키, 기간 시작일, 금액] — 0 인 칸은 없다 */
  cells: [key: string, period: string, amount: number][];
  trend: [period: string, value: number][];
  query: string;
  ms: number;
}

export interface LedgerList {
  columns: string[];
  rows: LedgerScalar[][];
}

export interface LedgerMatched {
  count: number;
  names: { name: string; amount: number; customers: number }[];
}

export interface LedgerCell {
  count: number;
  amount: number;
  items: { name: string; amount: number; qty: number }[];
}

/** 내 질문 기록 중 시험 실행을 통과한 것 — 새것부터 20개까지. */
export interface LedgerQueryItem {
  id: string;
  question: string;
  spec: LedgerSpecView;
  createdAt: string;
}

const BASE = `${ANALYTICS_SERVICE_BASE_URL}/ledger`;

/** 전부 조회다 — 명세가 커서 POST 로 보낼 뿐이다. */
export const ledgerApi = {
  examples: async (): Promise<LedgerExample[]> => {
    const response = await client.get<LedgerExample[]>(`${BASE}/examples`);
    return response.data;
  },

  recent: async (): Promise<LedgerQueryItem[]> => {
    const response = await client.get<LedgerQueryItem[]>(`${BASE}/queries`);
    return response.data;
  },

  run: async (
    spec: LedgerSpecView,
    zoom: LedgerZoom,
    bin: LedgerBin | null
  ): Promise<LedgerResult> => {
    const response = await client.post<LedgerResult>(`${BASE}/run`, {
      spec,
      zoom,
      ...(bin === null ? {} : { bin }),
    });
    return response.data;
  },

  list: async (
    spec: LedgerSpecView,
    bin: LedgerBin | null
  ): Promise<LedgerList> => {
    const response = await client.post<LedgerList>(`${BASE}/list`, {
      spec,
      ...(bin === null ? {} : { bin }),
    });
    return response.data;
  },

  matched: async (spec: LedgerSpecView): Promise<LedgerMatched> => {
    const response = await client.post<LedgerMatched>(`${BASE}/matched`, {
      spec,
    });
    return response.data;
  },

  cell: async (
    key: string,
    period: string,
    zoom: LedgerZoom
  ): Promise<LedgerCell> => {
    const response = await client.post<LedgerCell>(`${BASE}/cell`, {
      key,
      period,
      zoom,
    });
    return response.data;
  },
};
