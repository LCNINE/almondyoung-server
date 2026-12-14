import { useState } from 'react';
import { useWarehouse } from '../../app/warehouse-context';
import { useWorkerIdentity } from '../../app/useWorkerIdentity';
import { WarehouseDialog } from '../../domains/warehouse/WarehouseDialog';

function today() {
  const d = new Date();

  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

export function StationHome() {
  const worker = useWorkerIdentity();
  const { warehouseName } = useWarehouse();
  const [picking, setPicking] = useState(false);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3.5">
        <div className="text-xl font-extrabold text-[#18181b]">
          {worker.status === 'ready' ? `${worker.identity.name}님 ` : ''}
          <span className="text-sm font-normal text-[#71717a]">{today()}</span>
        </div>
        <button
          type="button"
          onClick={() => setPicking(true)}
          className="ml-auto flex h-[42px] items-center gap-2.5 rounded-[10px] border border-[#d4d7dd] bg-white px-3.5 text-[15px] text-[#18181b]"
        >
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="#6b7280"
            strokeWidth="1.8"
            aria-hidden
          >
            <path d="M3 10l9-6 9 6v10H3zM7 20v-6h10v6" />
          </svg>
          {warehouseName ?? '창고 선택'}
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="#6b7280"
            strokeWidth="2"
            aria-hidden
          >
            <path d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>
      {picking && <WarehouseDialog onClose={() => setPicking(false)} />}
    </div>
  );
}
