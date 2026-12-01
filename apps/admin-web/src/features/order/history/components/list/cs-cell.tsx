'use client';

import dayjs from 'dayjs';
import { cn } from '@/lib/utils/ui';
import { csActorText, type CsLine } from '../../utils/cs-lines';

function tooltip(line: CsLine, actor: string) {
  const when = line.at ? dayjs(line.at).format('YYYY-MM-DD HH:mm') : '';

  return [actor && `처리자: ${actor}`, when && `(${when})`, line.note]
    .filter(Boolean)
    .join(' ');
}

/** C/S상태 칸. 누르면 처리 창을 연다 */
export function CsCell({
  lines,
  operatorName,
  onOpen,
}: {
  lines: CsLine[];
  operatorName: (id: string | null | undefined) => string;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className="group/cs flex min-h-[60px] w-full cursor-pointer flex-col items-start justify-center text-left text-[12px] leading-[17px]"
      onClick={onOpen}
    >
      {lines.map((line) => (
        <span
          key={line.key}
          title={
            tooltip(line, csActorText(line.actorId, operatorName)) || undefined
          }
          className={cn(
            'line-clamp-3 break-all group-hover/cs:underline',
            !line.done && 'font-bold text-[#c20000]'
          )}
        >
          {line.text}
        </span>
      ))}
      {lines.length === 0 && (
        <span className="text-[#aaa] opacity-0 group-hover/cs:opacity-100 group-focus-visible/cs:opacity-100">
          C/S 처리
        </span>
      )}
    </button>
  );
}
