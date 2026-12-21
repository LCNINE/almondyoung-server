'use client';

import { useState } from 'react';
import { ChevronDown, Loader2 } from 'lucide-react';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import type { LedgerExample } from '@/lib/api/domains/analytics/ledger';
import { useLedgerAsk, useLedgerRecent } from '@/lib/services/analytics/ledger';
import { canAsk, LEDGER_QUESTION_MAX } from '../lib/screen-state';

interface AskBoxProps {
  pending: boolean;
  /** 담을 수 없는 질문의 이유 — 회색 한 줄. 오류는 템플릿의 오류 줄이 띄운다. */
  notice: string | null;
  onAsk: (question: string) => void;
  /** 최근 질문을 골랐다 — AI 를 부르지 않고 그 명세로 돈다. */
  onPick: (item: LedgerExample) => void;
}

/**
 * 질문 칸 · [묻기] · [최근]. 칸째 묻는 권한으로 판정한다 — [묻기] 만 감추면 Enter 로 물을 수 있다.
 * 권한이 확인되기 전에는 최근 질문도 읽지 않는다.
 */
export function AskBox(props: AskBoxProps) {
  return (
    <Can run={useLedgerAsk}>
      <AskRow {...props} />
    </Can>
  );
}

function AskRow({ pending, notice, onAsk, onPick }: AskBoxProps) {
  const [text, setText] = useState('');
  const recent = useLedgerRecent();
  const askable = !pending && canAsk(text);

  const submit = () => {
    if (askable) onAsk(text.trim());
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Input
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // 한글 조합을 끝내는 Enter 는 묻기가 아니다
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            submit();
          }}
          maxLength={LEDGER_QUESTION_MAX}
          aria-label="질문"
          placeholder="질문을 입력하세요"
          disabled={pending}
          className="min-w-0 flex-1 border-gray-300"
        />
        <Button
          type="button"
          onClick={submit}
          disabled={!askable}
          aria-busy={pending}
          className="bg-orange-500 hover:bg-orange-600"
        >
          {pending && <Loader2 className="h-4 w-4 animate-spin" />}
          묻기
        </Button>
        {recent.data && recent.data.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                className="border-gray-300 text-gray-700"
              >
                최근
                <ChevronDown className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-[28rem] max-w-[calc(100vw-2rem)]"
            >
              {recent.data.map((item) => (
                <DropdownMenuItem
                  key={item.id}
                  title={item.question}
                  onSelect={() => {
                    setText(item.question);
                    onPick(item);
                  }}
                >
                  <span className="min-w-0 truncate">{item.question}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {notice && (
        <p role="status" className="text-sm text-gray-500">
          {notice}
        </p>
      )}
    </div>
  );
}
