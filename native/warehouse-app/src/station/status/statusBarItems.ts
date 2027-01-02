import type { ServerReach } from '../../core/data/serverStatus';
import { isBoxCheck } from '../../core/operations/boxChecks';
import type { StoredOperation } from '../../core/operations/operationStore';
import type { TabKey } from '../keys';

export type StatusTone = 'ok' | 'bad' | 'warn' | 'idle';

export interface StatusItem {
  id: 'printer' | 'server' | 'unsent' | 'batch';
  label: string;
  tone: StatusTone;
  /** 칸에 마우스를 올리면 보이는 뜻 */
  hint?: string;
}

export interface BatchProgress {
  code: string;
  done: number;
  total: number;
}

export interface StatusInput {
  printer: { configured: boolean; lastFailed: boolean };
  server: ServerReach;
  unsent: number;
  batch: BatchProgress | null;
  tab: TabKey | null;
}

/** 보내는 중인 오퍼레이션은 이 시간이 지나거나 불확실해져야 «미전송» 이다 — 정상 전송의 깜빡임을 막는다(workStatus 와 같은 1.5초). */
export const UNSENT_AFTER_MS = 1500;

export function unsentCount(
  operations: readonly StoredOperation[],
  now: number
): number {
  // 박스에 묶인 결과 모름은 «확인할 일» 칸이 따로 센다
  return operations.filter(
    (o) =>
      !isBoxCheck(o) &&
      (o.status === 'uncertain' || now - o.createdAt >= UNSENT_AFTER_MS)
  ).length;
}

/**
 * 상태바 칸(스펙 §5.5). 프린터·서버는 늘 점으로, 미전송은 1 이상일 때만, 배치 진행은 F1·F2 에서만.
 * 스캐너 칸은 없다 — HID 리더기는 키보드라 연결 여부를 앱이 알 수 없고, 모르는 상태를 초록으로 그리지 않는다.
 */
export function statusBarItems(input: StatusInput): StatusItem[] {
  const items: StatusItem[] = [
    printerItem(input.printer),
    {
      id: 'server',
      label: '서버',
      tone:
        input.server === 'up' ? 'ok' : input.server === 'down' ? 'bad' : 'idle',
    },
  ];
  if (input.unsent > 0)
    items.push({ id: 'unsent', label: `미전송 ${input.unsent}`, tone: 'warn' });
  if (input.batch && (input.tab === 'F1' || input.tab === 'F2'))
    items.push({
      id: 'batch',
      label: `${input.batch.code} ${input.batch.done}/${input.batch.total}`,
      tone: 'idle',
    });
  return items;
}

// 초록은 «이름이 있고 마지막 전송이 실패하지 않았다»는 뜻뿐이다 — 꺼지거나 용지가 없어도 대기열은 받아 준다.
function printerItem(printer: StatusInput['printer']): StatusItem {
  if (!printer.configured) {
    return {
      id: 'printer',
      label: '프린터 미설정',
      tone: 'bad',
      hint: '설정에서 송장 프린터를 지정해 주세요. 지정 전에는 종이가 나오지 않아요.',
    };
  }

  if (printer.lastFailed) {
    return {
      id: 'printer',
      label: '프린터 보내기 실패',
      tone: 'bad',
      hint: '마지막 송장 전송이 실패했어요. 일부가 나왔을 수 있으니 종이가 나왔는지 먼저 확인하고, 전원·연결을 본 뒤 다시 인쇄해 주세요.',
    };
  }

  return {
    id: 'printer',
    label: '프린터 설정됨',
    tone: 'ok',
    hint: '송장 프린터가 지정돼 있고 마지막 전송이 실패하지 않았다는 뜻이에요. 종이가 나왔는지는 프린터에서 확인해 주세요.',
  };
}
