import type {
  AdminAlmondTemplateDetailDto,
  AlmondTemplatePrintCheckDto,
} from '@/lib/types/dto/products';
import type { PrintOptionsDto } from '@/lib/types/dto/print-catalog';

export type CheckTone = 'fail' | 'warn' | 'ok' | 'pending';

export interface CheckItem {
  tone: CheckTone;
  text: string;
  detail?: string;
}

export type OptionsState =
  | { status: 'loading' }
  | { status: 'unsupported' }
  | { status: 'error' }
  | { status: 'ready'; options: PrintOptionsDto };

export type QuoteState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; comboLabel: string; price: number }
  | { status: 'failed'; reason: string };

export type CheckVerdict =
  | { kind: 'unsupported' }
  | { kind: 'checking'; print: CheckItem[]; wowpress: CheckItem[] }
  | {
      kind: 'blocked';
      blocking: number;
      print: CheckItem[];
      wowpress: CheckItem[];
    }
  | { kind: 'passed'; print: CheckItem[]; wowpress: CheckItem[] };

// core 는 발주 사양이 없는 크기를 이 문구의 400 으로 돌려준다
export function isUnsupportedSizeError(
  status: number | undefined,
  message: string | null
): boolean {
  return status === 400 && !!message?.startsWith('Unsupported size');
}

const CLEAN_PRINT: CheckItem[] = [
  { tone: 'ok', text: '빈 문구·빈 사진 칸이 없어요' },
  { tone: 'ok', text: '글자가 인쇄하기에 충분히 커요' },
  { tone: 'ok', text: '모든 요소가 안전선 안에 있어요' },
];

function printItems(
  printCheck: AlmondTemplatePrintCheckDto | null
): CheckItem[] {
  if (!printCheck) {
    return [
      {
        tone: 'fail',
        text: '인쇄 전 확인 결과가 없어요',
        detail: '편집기에서 열어 저장하면 검사돼요',
      },
    ];
  }

  const issues: CheckItem[] = printCheck.issues.map((text) => ({
    tone: 'fail',
    text,
  }));
  const warnings: CheckItem[] = printCheck.warnings.map((text) => ({
    tone: 'warn',
    text,
  }));

  return [...(issues.length > 0 ? issues : CLEAN_PRINT), ...warnings];
}

function wowpressItems(options: OptionsState, quote: QuoteState): CheckItem[] {
  if (options.status === 'loading')
    return [{ tone: 'pending', text: '와우프레스 제품을 확인하는 중이에요' }];
  if (options.status === 'error' || options.status === 'unsupported') {
    return [
      {
        tone: 'fail',
        text: '와우프레스 정보를 불러오지 못했어요',
        detail: '잠시 뒤 다시 검사해 주세요',
      },
    ];
  }

  const { prodname, prodno, bleedMatches, cutsizeHalfMm } = options.options;
  const items: CheckItem[] = [
    { tone: 'ok', text: `${prodname} (${prodno})로 만들 수 있어요` },
  ];
  items.push(
    bleedMatches
      ? {
          tone: 'ok',
          text: `재단 여유 ${cutsizeHalfMm}mm가 와우프레스 작업 크기와 같아요`,
        }
      : {
          tone: 'fail',
          text: '편집기 재단 여유가 와우프레스 작업 크기와 달라요',
          detail: '개발 담당자에게 알려 주세요',
        }
  );

  if (quote.status === 'ok') {
    items.push({
      tone: 'ok',
      text: `방금 견적을 받았어요 · ${quote.comboLabel} 기준 ${quote.price.toLocaleString('ko-KR')}원`,
    });
  } else if (quote.status === 'failed') {
    items.push({
      tone: 'fail',
      text: '견적을 받지 못했어요',
      detail: quote.reason,
    });
  } else {
    items.push({ tone: 'pending', text: '견적을 받는 중이에요' });
  }

  return items;
}

export function checkVerdict(input: {
  printKind: boolean;
  printCheck: AlmondTemplatePrintCheckDto | null;
  options: OptionsState;
  quote: QuoteState;
}): CheckVerdict {
  if (!input.printKind || input.options.status === 'unsupported')
    return { kind: 'unsupported' };

  const print = printItems(input.printCheck);
  const wowpress = wowpressItems(input.options, input.quote);
  const all = [...print, ...wowpress];
  const blocking = all.filter((item) => item.tone === 'fail').length;

  if (blocking > 0) return { kind: 'blocked', blocking, print, wowpress };
  if (all.some((item) => item.tone === 'pending'))
    return { kind: 'checking', print, wowpress };

  return { kind: 'passed', print, wowpress };
}

export const DESIGN_CHANGED = '디자인이 바뀌었어요. 다시 검사해 주세요.';
export const WOWPRESS_UNCHECKED =
  '와우프레스 정보를 확인하지 못했어요. 다시 검사해 주세요.';
export const ALREADY_PUBLISHED = '이미 게시한 템플릿이에요.';

export type FreshGate = { allow: true } | { allow: false; reason: string };

// 게시 직전에 방금 다시 읽은 템플릿으로 한 번 더 막는다. 화면의 검사 결과는 다른 탭 저장으로 낡을 수 있다.
// 검사를 통과한 뒤 디자인이 저장됐으면(updatedAt 이 다르면) 크기·면·종류가 바뀌었을 수 있어 옛 옵션·가격으로 게시하지 않는다
export function freshCheckGate(
  fresh: Pick<
    AdminAlmondTemplateDetailDto,
    'printCheck' | 'updatedAt' | 'status'
  >,
  options: OptionsState,
  checkedUpdatedAt: string | undefined
): FreshGate {
  if (fresh.status === 'published') {
    return { allow: false, reason: ALREADY_PUBLISHED };
  }
  if (!checkedUpdatedAt || fresh.updatedAt !== checkedUpdatedAt) {
    return { allow: false, reason: DESIGN_CHANGED };
  }
  if (!fresh.printCheck || fresh.printCheck.issues.length > 0) {
    return { allow: false, reason: DESIGN_CHANGED };
  }
  if (options.status !== 'ready' || !options.options.bleedMatches) {
    return { allow: false, reason: WOWPRESS_UNCHECKED };
  }

  return { allow: true };
}

export const TEMPLATE_UNREAD =
  '템플릿을 다시 읽지 못했어요. 잠시 뒤 다시 시도해 주세요.';

// 템플릿을 새로 읽어 그 결과로만 판정한다. 막혀도 읽은 템플릿을 돌려줘 화면이 새 디자인 기준으로 다시 계산하게 한다
export async function readFreshGate(
  refresh: () => Promise<AdminAlmondTemplateDetailDto>,
  options: OptionsState,
  checkedUpdatedAt: string | undefined
): Promise<
  | { allow: true; fresh: AdminAlmondTemplateDetailDto }
  | { allow: false; reason: string; fresh?: AdminAlmondTemplateDetailDto }
> {
  let fresh: AdminAlmondTemplateDetailDto;
  try {
    fresh = await refresh();
  } catch {
    return { allow: false, reason: TEMPLATE_UNREAD };
  }

  const gate = freshCheckGate(fresh, options, checkedUpdatedAt);

  return gate.allow ? { allow: true, fresh } : { ...gate, fresh };
}

export const CHANGED_AFTER_CREATE =
  '상품을 만든 뒤 디자인이 바뀌었어요. 개발 담당자에게 알려 주세요.';
export const LINKED_ELSEWHERE =
  '다른 상품으로 이미 게시한 템플릿이에요. 개발 담당자에게 알려 주세요.';

export type LinkRetryGate =
  | { action: 'link' }
  | { action: 'done' }
  | { action: 'block'; reason: string };

// 상품은 만들고 연결만 남은 경우. 상품은 게시 요청 때 읽은 디자인으로 만들어졌으므로 그 뒤 저장된 디자인에는 연결하지 않는다.
// 연결 요청이 실제로는 반영됐는데 응답만 못 받았으면 템플릿이 이미 그 상품으로 게시돼 있다
export function linkRetryGate(
  fresh: Pick<
    AdminAlmondTemplateDetailDto,
    'status' | 'productId' | 'updatedAt'
  >,
  masterId: string,
  publishedUpdatedAt: string | undefined
): LinkRetryGate {
  if (fresh.status === 'published') {
    return fresh.productId.toLowerCase() === masterId.toLowerCase()
      ? { action: 'done' }
      : { action: 'block', reason: LINKED_ELSEWHERE };
  }
  if (!publishedUpdatedAt || fresh.updatedAt !== publishedUpdatedAt) {
    return { action: 'block', reason: CHANGED_AFTER_CREATE };
  }

  return { action: 'link' };
}

export async function readLinkRetryGate(
  refresh: () => Promise<AdminAlmondTemplateDetailDto>,
  masterId: string,
  publishedUpdatedAt: string | undefined
): Promise<LinkRetryGate> {
  try {
    return linkRetryGate(await refresh(), masterId, publishedUpdatedAt);
  } catch {
    return { action: 'block', reason: TEMPLATE_UNREAD };
  }
}
