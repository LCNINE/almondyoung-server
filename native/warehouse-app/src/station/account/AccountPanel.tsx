import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { getVersion } from '@tauri-apps/api/app';
import { useSession } from '../../app/session-context';
import { useWarehouse } from '../../app/warehouse-context';
import { useWorkerIdentity } from '../../app/useWorkerIdentity';
import { errorMessage } from '../../core/data/errorMessage';
import { cn } from '../../core/design/cn';
import { useUnresolvedWork } from '../../core/operations/workArea';
import { useWarehouses } from '../../domains/warehouse/useWarehouses';
import { useStationStatus } from '../status/useStationStatus';

const ROW =
  'flex min-h-12 w-full items-center justify-between gap-3 rounded-[10px] border-0 bg-transparent px-3 py-1.5 text-left text-base text-[#1d1d1f] hover:bg-[#f2f2f4] disabled:bg-transparent disabled:text-[#6e6e73]';
const ANSWER = 'h-12 flex-1 rounded-xl border-0 text-base font-semibold';
const PRINTER_TEXT: Record<string, string> = {
  '프린터 미설정': '아직 정하지 않았어요',
  '프린터 보내기 실패': '마지막 송장을 보내지 못했어요',
  '프린터 설정됨': '정해 뒀어요',
};

function Line() {
  return <hr className="mx-3 my-2 border-0 border-t border-[#ececf0]" />;
}

/** 지금 로그인한 사람과 작업 창고. 메뉴·발송·아래 띠가 같은 창을 연다. */
export function AccountPanel({
  onGo,
  hasWarehouses = true,
  hasStation = false,
  lockedText,
}: {
  onGo(): void;
  hasWarehouses?: boolean;
  hasStation?: boolean;
  /** 있으면 계정을 바꿀 수 없는 까닭으로 보인다 */
  lockedText?: string;
}) {
  const worker = useWorkerIdentity();
  const [isAsking, setIsAsking] = useState(false);
  const identity = worker.status === 'ready' ? worker.identity : null;

  if (isAsking && !lockedText)
    return <SignOutAsk onBack={() => setIsAsking(false)} />;

  return (
    <>
      <div className="px-3 pt-2.5 pb-1.5">
        <div className="text-xl font-bold">
          {identity?.name ?? '로그인한 사람'}
        </div>
        {identity?.loginId && (
          <div className="mt-0.5 text-sm text-[#6e6e73]">
            아이디 {identity.loginId}
          </div>
        )}
        {worker.status === 'failed' && (
          <button
            type="button"
            className="h-11 border-0 bg-transparent p-0 text-sm text-[#0066cc]"
            onClick={worker.retry}
          >
            이름을 불러오지 못했어요. 다시 확인
          </button>
        )}
      </div>
      {hasWarehouses && <Warehouses onPicked={onGo} />}
      {hasStation && <Station onGo={onGo} />}
      <Line />
      <button
        type="button"
        className={ROW}
        disabled={lockedText !== undefined}
        onClick={() => setIsAsking(true)}
      >
        <span>
          다른 계정으로 로그인
          {lockedText && (
            <span className="mt-0.5 block text-[13px]">{lockedText}</span>
          )}
        </span>
      </button>
    </>
  );
}

function Warehouses({ onPicked }: { onPicked(): void }) {
  const { warehouseId, setWarehouse } = useWarehouse();
  const { data, isLoading, error } = useWarehouses();

  return (
    <>
      <Line />
      <div className="px-3 pt-2 pb-1 text-[13px] text-[#6e6e73]">작업 창고</div>
      {isLoading && <p className="m-0 px-3 py-2">불러오는 중…</p>}
      {error && (
        <p role="alert" className="m-0 px-3 py-2 text-[#d70015]">
          {errorMessage(error)}
        </p>
      )}
      <ul aria-label="작업 창고" className="m-0 list-none p-0">
        {data?.map((w) => (
          <li key={w.id}>
            <button
              type="button"
              aria-pressed={w.id === warehouseId}
              className={cn(ROW, w.id === warehouseId && 'font-semibold')}
              onClick={() => {
                setWarehouse({ id: w.id, name: w.name });
                onPicked();
              }}
            >
              {w.name}
              {w.id === warehouseId && (
                <svg
                  aria-hidden="true"
                  width="18"
                  height="18"
                  viewBox="0 0 18 18"
                  fill="none"
                  stroke="#0a6cff"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M3.5 9.5 7.5 13.5 14.5 5" />
                </svg>
              )}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Station({ onGo }: { onGo(): void }) {
  const status = useStationStatus();
  const printer = status.find((item) => item.id === 'printer');
  const server = status.find((item) => item.id === 'server');
  const unsent = status.find((item) => item.id === 'unsent');
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    getVersion().then(
      (v) => live && setVersion(v),
      () => {}
    );

    return () => {
      live = false;
    };
  }, []);

  const serverText =
    server?.tone === 'ok'
      ? '서버 연결됨'
      : server?.tone === 'bad'
        ? '서버 연결 끊김'
        : '서버 확인 중';

  return (
    <>
      <Line />
      <Link to="/settings" onClick={onGo} className={ROW}>
        <span>
          송장 프린터
          <span
            className={cn(
              'mt-0.5 block text-[13px]',
              printer?.tone === 'ok' ? 'text-[#6e6e73]' : 'text-[#d70015]'
            )}
          >
            {printer && (PRINTER_TEXT[printer.label] ?? printer.label)}
          </span>
        </span>
        <span className="text-[15px] text-[#0066cc]">설정</span>
      </Link>
      <p
        className={cn(
          'm-0 px-3 py-1 text-[13px]',
          server?.tone === 'bad' || unsent ? 'text-[#d70015]' : 'text-[#6e6e73]'
        )}
      >
        {[serverText, unsent?.label, version && `앱 ${version}`]
          .filter(Boolean)
          .join(' · ')}
      </p>
    </>
  );
}

function SignOutAsk({ onBack }: { onBack(): void }) {
  const session = useSession();
  const { count, unknown } = useUnresolvedWork();
  const [isBusy, setIsBusy] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);

  const signOut = async () => {
    setIsBusy(true);
    setHasFailed(false);

    try {
      await (session.signOut ?? session.logout)();
    } catch {
      setHasFailed(true);
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="px-3 pt-3.5 pb-3">
      <div className="text-lg font-bold">로그아웃하고 바꿀까요?</div>
      <p className="mt-1.5 mb-[18px] text-[15px] leading-normal text-[#6e6e73]">
        {count > 0 || unknown ? (
          <>
            {count > 0
              ? `결과를 확인하지 못한 작업이 ${count}건 있어요.`
              : '이 기기에 남은 작업을 아직 확인하지 못했어요.'}{' '}
            로그아웃하면 이 계정으로 다시 로그인할 때까지 확인할 수 없어요
          </>
        ) : (
          '로그인 화면이 열려요'
        )}
      </p>
      {hasFailed && (
        <p role="alert" className="mt-0 mb-3 text-sm text-[#d70015]">
          로그아웃하지 못했어요. 다시 눌러 주세요
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          autoFocus
          className={cn(ANSWER, 'bg-[#f2f2f4] hover:bg-[#e8e8ec]')}
          disabled={isBusy}
          onClick={onBack}
        >
          취소
        </button>
        <button
          type="button"
          className={cn(ANSWER, 'bg-[#0a6cff] text-white hover:bg-[#0860e6]')}
          disabled={isBusy}
          onClick={() => void signOut()}
        >
          로그아웃
        </button>
      </div>
    </div>
  );
}
