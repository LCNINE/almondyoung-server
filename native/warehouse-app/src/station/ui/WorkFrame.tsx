import type { ReactNode } from 'react';

export function WorkFrame({
  meta,
  sentence,
  scan,
  list,
  side,
  actions,
  intake,
}: {
  meta: ReactNode;
  sentence: ReactNode;
  scan: ReactNode;
  list: ReactNode;
  side?: ReactNode;
  actions: ReactNode;
  intake?: 'open' | 'blocked';
}) {
  return (
    <div
      data-intake={intake}
      className="flex h-full min-h-0 flex-col gap-4 max-[700px]:h-auto"
    >
      <div className="flex shrink-0 flex-wrap items-stretch gap-4">
        <div className="flex min-w-0 flex-[1_1_420px]">{scan}</div>
        <div className="flex min-w-0 flex-[1_1_420px] flex-col justify-center gap-0.5 px-2">
          <div className="text-[15px] text-[#3f3f46]">{meta}</div>
          {sentence}
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-wrap gap-4 max-[700px]:flex-col">
        <div
          data-slot="work"
          className="flex min-h-0 min-w-0 flex-[999_1_580px] flex-col gap-3 rounded-2xl bg-white px-6 py-[22px]"
        >
          {list}
          {actions ? <div className="mt-auto shrink-0">{actions}</div> : null}
        </div>
        {side ? (
          <div
            data-slot="side"
            className="flex min-h-0 min-w-0 flex-[1_1_340px] flex-col gap-3"
          >
            {side}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function WorkSentence({
  children,
  note,
}: {
  children: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-[34px] leading-tight font-black tracking-[-0.8px] text-[#18181b]">
        {children}
      </p>
      {note ? <p className="text-[15px] text-[#3f3f46]">{note}</p> : null}
    </div>
  );
}
