import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useSession } from '../../app/session-context';
import { IdleFrame } from '../IdleBar';
import { WarehouseChoices } from './WarehouseChoices';

/** 로그인한 작업대에 고른 창고가 없을 때 작업 화면 대신 뜬다. */
export function WarehouseGate() {
  const session = useSession();
  const navigate = useNavigate();
  const path = useRouterState({ select: (state) => state.location.pathname });

  const start = () => {
    if (path !== '/returns') {
      void navigate({ to: '/outbound' });
    }
  };

  return (
    <IdleFrame
      settings={
        <button
          type="button"
          onClick={() => void (session.signOut ?? session.logout)()}
          className="self-start rounded-[10px] border border-[#d4d4d8] px-3.5 py-2.5 text-[15px] font-bold text-[#18181b]"
        >
          로그아웃
        </button>
      }
    >
      <h1 className="mb-2 text-[44px] leading-[1.2] font-black tracking-[-1.5px] whitespace-pre-line">
        {'어느 창고에서\n일하나요'}
      </h1>
      <WarehouseChoices onPicked={start} />
      <p className="text-[15px] text-[#3f3f46]">
        나중에 아래 띠의 설정에서 바꿀 수 있어요
      </p>
    </IdleFrame>
  );
}
