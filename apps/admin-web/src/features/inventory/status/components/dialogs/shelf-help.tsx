import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';

export function ShelfHelp() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="위치 도움말"
          className="ml-1 inline-flex size-4 items-center justify-center rounded-full bg-[#666] align-middle text-[11px] leading-none font-bold text-white"
        >
          <span aria-hidden="true">?</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="위치 도움말"
        align="start"
        className="flex w-[340px] flex-col gap-1.5 bg-white text-left text-[12px] leading-[1.5] break-keep text-[#333]"
      >
        <b>선반까지 한 번에 넣을 수 있어요</b>
        <span>정해진 선반이 있으면 미리 채워져요.</span>
        <span>다른 선반에 넣으려면 번호를 적거나 찍어 주세요.</span>
        <span>
          정해진 선반이 없는 상품은 비워 둬도 돼요. 적치에서 나중에 넣을 수
          있어요.
        </span>
      </PopoverContent>
    </Popover>
  );
}
