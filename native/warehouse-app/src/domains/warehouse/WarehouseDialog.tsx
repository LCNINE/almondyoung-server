import { WarehousePicker } from './WarehousePicker';

export function WarehouseDialog({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/45">
      <button
        type="button"
        aria-label="창 닫기"
        onClick={onClose}
        className="absolute inset-0 cursor-default"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="작업 창고 선택"
        className="relative flex max-h-[80vh] w-[460px] max-w-[calc(100vw-32px)] flex-col gap-2.5 overflow-y-auto rounded-2xl bg-white p-6 shadow-[0_20px_50px_rgba(0,0,0,0.3)]"
      >
        <div className="flex items-center">
          <span className="text-xl font-extrabold text-[#18181b]">
            작업 창고 선택
          </span>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto text-sm text-[#71717a]"
          >
            닫기
          </button>
        </div>
        <p className="mb-1 text-[13px] text-[#71717a]">
          고른 창고의 출고 · 입고 · 재고만 보여요
        </p>
        <WarehousePicker onPicked={onClose} />
      </div>
    </div>
  );
}
