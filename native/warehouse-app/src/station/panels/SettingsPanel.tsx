import { useEffect, useState, type ReactNode } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { useSession } from '../../app/session-context';
import { useWarehouse } from '../../app/warehouse-context';
import { useWorkerIdentity } from '../../app/useWorkerIdentity';
import { cn } from '../../core/design/cn';
import { WarehouseDialog } from '../../domains/warehouse/WarehouseDialog';
import { useStationStatus } from '../status/useStationStatus';
import { PanelButton, PanelLink } from './rows';

function Row({
  label,
  value,
  bad,
  action,
}: {
  label: string;
  value: ReactNode;
  bad?: boolean;
  action: ReactNode;
}) {
  return (
    <li className="flex items-center gap-3 border-t border-[#eef0f2] py-3.5">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] text-[#52525b]">{label}</div>
        <div
          className={cn(
            'truncate text-[17px] font-bold',
            bad ? 'text-[#b91c1c]' : 'text-[#18181b]'
          )}
        >
          {value}
        </div>
      </div>
      {action}
    </li>
  );
}

export function SettingsPanel({ onGo }: { onGo(): void }) {
  const { warehouseName } = useWarehouse();
  const worker = useWorkerIdentity();
  const session = useSession();
  const status = useStationStatus();
  const printer = status.find((item) => item.id === 'printer');
  const server = status.find((item) => item.id === 'server');
  const [picking, setPicking] = useState(false);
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
      <ul>
        <Row
          label="작업 창고"
          value={warehouseName ?? '창고를 고르세요'}
          action={
            <PanelButton onClick={() => setPicking(true)}>바꾸기</PanelButton>
          }
        />
        <Row
          label="송장 프린터"
          value={printer?.label ?? '프린터'}
          bad={printer?.tone === 'bad' || printer?.tone === 'warn'}
          action={
            <PanelLink to="/settings" onGo={onGo}>
              설정
            </PanelLink>
          }
        />
        <Row
          label="로그인"
          value={
            worker.status === 'ready' ? worker.identity.name : '로그인한 사람'
          }
          action={
            <PanelButton
              onClick={() => void (session.signOut ?? session.logout)()}
            >
              로그아웃
            </PanelButton>
          }
        />
      </ul>
      <p
        className={cn(
          'border-t border-[#eef0f2] pt-3 text-[13px]',
          server?.tone === 'bad' ? 'text-[#b91c1c]' : 'text-[#52525b]'
        )}
      >
        {version ? `${serverText} · 앱 ${version}` : serverText}
      </p>
      {picking && <WarehouseDialog station onClose={() => setPicking(false)} />}
    </>
  );
}
