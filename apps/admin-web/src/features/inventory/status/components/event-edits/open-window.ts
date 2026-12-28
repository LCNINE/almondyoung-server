import { toast } from 'sonner';
import type { StockEventEditsQuery } from '@/lib/types/dto/inventory';

export type EditKind = StockEventEditsQuery['kind'];

export const EDIT_LIST_NAMES: Record<EditKind, string> = {
  edit: '수정된 입출고목록',
  delete: '삭제된 입출고목록',
};

/** 열려 있는 창에 보던 조건 그대로 다시 읽으라고 보낸다 */
export const REFRESH_EDITS = 'stock-event-edits:refresh';

const EDITS_PATH = '/stock-event-edits-window';
const FEATURES = 'width=1200,height=889,scrollbars=yes,resizable=yes';

function addressOf(opened: Window): string | null {
  try {
    const { pathname, search } = opened.location;

    return `${pathname}${search}`;
  } catch {
    // 로그인하러 다른 주소에 가 있으면 읽지 못한다
    return null;
  }
}

/** 창은 종류마다 하나다. 그 종류를 이미 보고 있으면 보던 조건을 두고 앞으로 가져와 다시 읽게 한다 */
export function openStockEventEdits(kind: EditKind) {
  const address = `${EDITS_PATH}?kind=${kind}`;
  const name = `stockEventEditsWindow-${kind}`;
  const opened = window.open('', name, FEATURES);
  const watching = !!opened && addressOf(opened) === address;
  const shown =
    opened && !watching ? window.open(address, name, FEATURES) : opened;

  if (!shown) {
    toast.error(
      `팝업이 막혀 ${EDIT_LIST_NAMES[kind]}을 열지 못했어요. 브라우저에서 팝업을 허용해 주세요`
    );

    return;
  }

  shown.focus();

  if (watching) shown.postMessage(REFRESH_EDITS, window.location.origin);
}
