import { useState } from 'react';
import {
  localStoragePrefs,
  type DevicePrefs,
} from '../../core/data/devicePrefs';
import { IdleFrame } from '../../station/IdleBar';
import { forgetLastWorker, lastUsedText, readLastWorker } from '../lastWorker';
import { useSession } from '../session-context';
import { useWarehouse } from '../warehouse-context';

export function LoginScreen({
  station = false,
  prefs = localStoragePrefs,
  now = () => new Date(),
}: {
  station?: boolean;
  prefs?: DevicePrefs;
  now?: () => Date;
}) {
  const session = useSession();
  const { warehouseName } = useWarehouse();
  const [last, setLast] = useState(() => readLastWorker(prefs));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [switching, setSwitching] = useState(false);

  async function login(asSomeoneElse: boolean) {
    if (asSomeoneElse) {
      forgetLastWorker(prefs);
      setLast(null);
      setSwitching(true);
    }

    setBusy(true);
    setFailed(false);
    try {
      await session.login(
        undefined,
        asSomeoneElse || switching ? 'login' : undefined
      );
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const where = [
    warehouseName,
    last && `${lastUsedText(last.at, now())}까지 썼어요`,
  ]
    .filter(Boolean)
    .join(' · ');

  const body = (
    <>
      <h1 className="text-[44px] leading-[1.2] font-black tracking-[-1.5px] whitespace-pre-line">
        {last ? `${last.name} 님,\n이어서 할까요` : '로그인하고\n시작할까요'}
      </h1>
      {last && <p className="text-[17px] text-[#3f3f46]">{where}</p>}
      <button
        type="button"
        disabled={busy}
        onClick={() => void login(false)}
        className="mt-2 h-[84px] rounded-2xl bg-[#1d4ed8] text-[26px] font-black text-white disabled:bg-[#a1a1aa]"
      >
        {busy ? '브라우저에서 로그인하는 중…' : '로그인'}
      </button>
      {last && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void login(true)}
          className="h-[60px] rounded-2xl border border-[#d4d4d8] bg-white text-lg font-bold text-[#18181b] disabled:text-[#a1a1aa]"
        >
          다른 사람으로 로그인
        </button>
      )}
      {failed ? (
        <p role="alert" className="text-[15px] font-bold text-[#b91c1c]">
          로그인하지 못했어요 · 다시 눌러 주세요
        </p>
      ) : (
        <p className="text-[15px] text-[#3f3f46]">
          브라우저가 열리고, 로그인하면 이 창으로 돌아와요
        </p>
      )}
    </>
  );

  if (station) return <IdleFrame>{body}</IdleFrame>;

  return (
    <div className="mx-auto mt-16 flex max-w-sm flex-col gap-4">{body}</div>
  );
}
