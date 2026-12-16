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
      <div className="grid shrink-0 grid-cols-[minmax(320px,1fr)_minmax(0,1.6fr)] items-start gap-[22px] max-[700px]:flex max-[700px]:flex-col">
        <div className="min-w-0">{scan}</div>
        <div className="flex min-w-0 flex-col gap-2">
          <div className="text-sm text-[#52525b]">{meta}</div>
          {sentence}
        </div>
      </div>
      <div
        className={
          side
            ? 'grid min-h-0 flex-1 grid-cols-[minmax(0,1.85fr)_minmax(300px,1fr)] gap-[22px] max-[700px]:flex max-[700px]:flex-col'
            : 'flex min-h-0 flex-1 flex-col'
        }
      >
        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          {list}
          {actions}
        </div>
        {side ? (
          <div data-slot="side" className="flex min-h-0 min-w-0 flex-col gap-3">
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
      <p className="text-[30px] leading-tight font-black tracking-[-0.5px] text-[#18181b]">
        {children}
      </p>
      {note ? <p className="text-sm text-[#52525b]">{note}</p> : null}
    </div>
  );
}
