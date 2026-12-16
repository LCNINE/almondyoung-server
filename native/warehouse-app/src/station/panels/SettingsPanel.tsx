import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useSession } from '../../app/session-context';
import { useWarehouse } from '../../app/warehouse-context';
import { useWorkerIdentity } from '../../app/useWorkerIdentity';
import { cn } from '../../core/design/cn';
import { WarehouseDialog } from '../../domains/warehouse/WarehouseDialog';
import { useStationStatus } from '../status/useStationStatus';
import { PanelButton, PanelLink, PanelRow } from './rows';

export function SettingsPanel({ onGo }: { onGo(): void }) {
  const { warehouseName } = useWarehouse();
  const worker = useWorkerIdentity();
  const session = useSession();
  const queryClient = useQueryClient();
  const status = useStationStatus().filter((item) => item.id !== 'batch');
  const [picking, setPicking] = useState(false);

  return (
    <>
      <ul>
        <PanelRow
          title={warehouseName ?? '창고를 고르세요'}
          sub="작업 창고"
          action={
            <PanelButton onClick={() => setPicking(true)}>
              창고 바꾸기
            </PanelButton>
          }
        />
        {status.map((item) => (
          <PanelRow
            key={item.id}
            title={
              <span
                className={cn(
                  item.tone === 'bad' || item.tone === 'warn'
                    ? 'text-[#b91c1c]'
                    : ''
                )}
              >
                {item.label}
              </span>
            }
            sub={item.hint}
            action={null}
          />
        ))}
        <PanelRow
          title="프린터와 기기 설정"
          sub="송장·라벨 프린터, 명령 바코드 시트"
          action={
            <PanelLink to="/settings" onGo={onGo}>
              프린터와 기기 설정
            </PanelLink>
          }
        />
        <PanelRow
          title={
            worker.status === 'ready' ? worker.identity.name : '로그인한 사람'
          }
          sub="로그인"
          action={
            <PanelButton
              onClick={() => void (session.signOut ?? session.logout)()}
            >
              로그아웃
            </PanelButton>
          }
        />
      </ul>
      <div className="flex border-t border-[#eef0f2] pt-3">
        <PanelButton onClick={() => void queryClient.invalidateQueries()}>
          새로고침
        </PanelButton>
      </div>
      {picking && <WarehouseDialog station onClose={() => setPicking(false)} />}
    </>
  );
}
