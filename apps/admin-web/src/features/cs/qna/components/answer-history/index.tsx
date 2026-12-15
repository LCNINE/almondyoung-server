'use client';

import { useState } from 'react';
import { Container } from '@/components/admin-ui-experimental/common/container';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Can } from '@/components/auth/can';
import {
  useAnswerRevisions,
  useQuestion,
  useUpdateAnswer,
} from '@/lib/services/qna';
import { useOptionalAdminUser } from '@/lib/services/users';
import { cn } from '@/lib/utils/ui';
import { diffLines, type DiffLine } from '../../lib/diff-lines';
import { useAnswerDraft } from '../answer-draft-context';

type Version = {
  key: string;
  adminUserId: string;
  content: string;
  at: string;
};

function AdminName({ id }: { id: string }) {
  const { data } = useOptionalAdminUser(id);

  return <>{data?.username ?? data?.nickname ?? '관리자'}</>;
}

const LINE_STYLE: Record<DiffLine['kind'], string> = {
  same: 'text-neutral-700',
  add: 'bg-emerald-50 text-emerald-900',
  del: 'bg-red-50 text-red-900 line-through',
};

const LINE_MARK: Record<DiffLine['kind'], string> = {
  same: '',
  add: '+',
  del: '−',
};

function countChanges(lines: DiffLine[]) {
  return {
    added: lines.filter((l) => l.kind === 'add').length,
    removed: lines.filter((l) => l.kind === 'del').length,
  };
}

export function AnswerHistory({ questionId }: { questionId: string }) {
  const { data: question } = useQuestion(questionId);
  const answer = question.answer;
  const {
    data: revisions,
    isLoading,
    isError,
  } = useAnswerRevisions(questionId, answer !== null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const { load } = useAnswerDraft();

  if (!answer) {
    return null;
  }

  const versions: Version[] = [
    ...(revisions ?? []).map((r) => ({
      key: r.id,
      adminUserId: r.adminUserId,
      content: r.content,
      at: r.writtenAt,
    })),
    {
      key: 'current',
      adminUserId: answer.adminUserId,
      content: answer.content,
      at: answer.updatedAt,
    },
  ];
  const lastIndex = versions.length - 1;
  const found = versions.findIndex((v) => v.key === selectedKey);
  const selectedIndex = found === -1 ? lastIndex : found;
  const selected = versions[selectedIndex];
  const previous = selectedIndex > 0 ? versions[selectedIndex - 1] : null;
  const selectedLines = diffLines(previous?.content ?? null, selected.content);
  const title = (i: number) => (i === 0 ? '첫 답변' : `수정 ${i}`);

  return (
    <Container className="p-5">
      <h3 className="text-[15px] font-bold">답변 수정 이력</h3>

      {isLoading ? (
        <div className="flex justify-center p-4">
          <Spinner />
        </div>
      ) : isError ? (
        <p className="text-muted-foreground mt-2 text-sm">
          이력을 불러오지 못했어요
        </p>
      ) : (
        <>
          <p className="text-muted-foreground mt-1 mb-4 text-[13px]">
            {lastIndex === 0
              ? '아직 수정한 적 없어요'
              : '고객에게는 현재 답변만 보여요. 지난 답변을 누르면 앞 버전에서 바뀐 줄을 볼 수 있어요.'}
          </p>

          <ol>
            {versions.map((v, i) => {
              const isCurrent = i === lastIndex;
              const isSelected = i === selectedIndex;
              const prev = i > 0 ? versions[i - 1] : null;
              const { added, removed } = countChanges(
                diffLines(prev?.content ?? null, v.content)
              );

              return (
                <li key={v.key} className="flex gap-3">
                  <div className="flex w-4 shrink-0 flex-col items-center">
                    <span
                      className={cn(
                        'mt-3 size-3 shrink-0 rounded-full',
                        isCurrent ? 'bg-primary' : 'bg-neutral-400',
                        isSelected && 'ring-primary/20 ring-4'
                      )}
                    />
                    {!isCurrent && (
                      <span className="bg-border mt-1 w-0.5 flex-1" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 pb-3">
                    <button
                      type="button"
                      onClick={() => setSelectedKey(v.key)}
                      aria-pressed={isSelected}
                      aria-controls="answer-version-detail"
                      className={cn(
                        'w-full rounded-lg border px-3 py-2 text-left',
                        isSelected && 'border-primary bg-primary/5'
                      )}
                    >
                      <span className="flex items-center gap-1.5 text-sm font-semibold">
                        {title(i)}
                        {isCurrent && (
                          <span className="bg-primary/10 text-primary rounded-full px-2 py-0.5 text-[11px]">
                            현재
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 block text-[13px] text-neutral-600">
                        <AdminName id={v.adminUserId} /> ·{' '}
                        {new Date(v.at).toLocaleString('ko-KR')}
                      </span>
                      <span className="text-muted-foreground mt-0.5 block text-xs">
                        {prev === null ? (
                          '처음 등록한 답변'
                        ) : (
                          <>
                            {prev.adminUserId === v.adminUserId ? (
                              '직접 고침'
                            ) : (
                              <>
                                <AdminName id={prev.adminUserId} /> 답변을
                                덮어씀
                              </>
                            )}
                            {` · ${added}줄 추가 · ${removed}줄 삭제`}
                          </>
                        )}
                      </span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>

          {lastIndex > 0 && (
            <div id="answer-version-detail" className="mt-1 border-t pt-4">
              <p className="text-sm font-bold">
                {title(selectedIndex)}
                {previous && ` · ${title(selectedIndex - 1)}과 비교`}
              </p>
              <div className="mt-2.5 rounded-lg border py-2 text-[13px] leading-relaxed">
                {selectedLines.map((line, i) => (
                  <div
                    key={i}
                    className={cn(
                      'px-3 whitespace-pre-wrap',
                      LINE_STYLE[line.kind]
                    )}
                  >
                    <span className="text-muted-foreground inline-block w-4">
                      {LINE_MARK[line.kind]}
                    </span>
                    {line.text || ' '}
                  </div>
                ))}
              </div>
              {selectedIndex !== lastIndex && (
                <Can run={useUpdateAnswer}>
                  <Button
                    variant="outline"
                    className="mt-2.5 w-full"
                    onClick={() => load(selected.content)}
                  >
                    이 버전을 답변 칸에 불러오기
                  </Button>
                </Can>
              )}
            </div>
          )}
        </>
      )}
    </Container>
  );
}
