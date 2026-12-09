import { cn } from '@/lib/utils/ui';

export const LIST_BUTTON =
  'inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-[#bbb] bg-white px-2.5 text-[13px] hover:bg-[#f3f3f3] disabled:cursor-not-allowed disabled:text-[#aaa] disabled:hover:bg-white';
export const LIST_BUTTON_PRIMARY =
  'inline-flex h-8 items-center whitespace-nowrap rounded-[3px] border border-[#02467e] bg-[#025497] px-3 text-[13px] font-bold text-white hover:bg-[#02467e] disabled:cursor-not-allowed disabled:border-[#a9bfd2] disabled:bg-[#a9bfd2]';
export const LIST_MINI =
  'h-[23px] whitespace-nowrap rounded-[2px] border border-[#b5b5b5] bg-white px-1 text-[12px] font-bold hover:border-[#7aa7d6] hover:bg-[#e9f2fc] disabled:cursor-not-allowed disabled:border-[#ccc] disabled:bg-white disabled:text-[#aaa]';
export const LIST_LINK =
  'text-[#1d4f91] hover:underline disabled:cursor-not-allowed disabled:text-[#aaa] disabled:no-underline';
export const LIST_TABLE =
  'w-full border-collapse border-t-2 border-b-2 border-t-[#066d9b] border-b-[#b5b5b5] [&_td]:border [&_td]:border-[#dbdbdb] [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-[#dbdbdb] [&_th]:border-b-2 [&_th]:border-b-[#b5b5b5] [&_th]:bg-[#f8f8f8] [&_th]:px-2 [&_th]:py-[5px] [&_th]:text-center [&_td:first-child]:border-l-0 [&_td:last-child]:border-r-0 [&_th:first-child]:border-l-0 [&_th:last-child]:border-r-0';
export const LIST_INPUT =
  'h-6 rounded-[2px] border border-[#b6bec6] bg-white px-2.5 text-[12px] disabled:bg-[#eee]';
/** 왼쪽 칸이 항목 이름인 표 */
export const LIST_FORM_TABLE =
  'w-full border-collapse border-t-2 border-t-[#066d9b] [&_td]:border-b [&_td]:border-[#dbdbdb] [&_td]:px-5 [&_td]:py-1 [&_th]:w-[150px] [&_th]:border-r [&_th]:border-b [&_th]:border-[#dbdbdb] [&_th]:bg-[#f8f8f8] [&_th]:px-5 [&_th]:py-1.5 [&_th]:text-left';
export const LIST_SMALL_PRIMARY =
  'inline-flex h-[25px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[#02467e] bg-[#025497] px-2 text-[11px] font-bold text-white hover:bg-[#02467e] disabled:cursor-not-allowed disabled:border-[#a9bfd2] disabled:bg-[#a9bfd2]';
export const LIST_SMALL =
  'inline-flex h-[25px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[#ccc] bg-white px-2 text-[11px] hover:bg-[#f3f3f3] disabled:cursor-not-allowed disabled:text-[#aaa]';
export const LIST_SMALL_DANGER =
  'inline-flex h-[25px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[#c20000] bg-white px-2 text-[11px] text-[#c20000] hover:bg-[#fff3f3] disabled:cursor-not-allowed disabled:border-[#ccc] disabled:text-[#aaa]';
export const LIST_ACTION = `${LIST_SMALL} w-[110px] shrink-0 justify-center font-bold text-[#333]`;

export const CS_TITLE =
  "flex items-center gap-1.5 text-[13px] font-bold text-[#333] before:h-3 before:w-[3px] before:bg-[#066d9b] before:content-['']";

export const CS_FORM_TABLE = cn(
  LIST_FORM_TABLE,
  'table-fixed [&_td]:px-3 [&_td]:py-1.5 [&_th]:w-[100px] [&_th]:px-3 [&_th]:font-bold'
);

export const CS_LIST_TABLE = cn(LIST_TABLE, '[&_td]:align-top');

export const CS_TEXTAREA =
  'w-full rounded-[2px] border border-[#b6bec6] bg-white px-2 py-1.5 text-[13px] leading-[1.5] focus:border-[#7aa7d6] focus:outline-none disabled:bg-[#eee]';
