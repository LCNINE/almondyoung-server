'use client';

import { useState } from 'react';
import { Can, CanOpen } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import { useBulkUpsertVariantMatching } from '@/lib/services/matching/mutations';
import {
  useCopyMaster,
  useCreateMaster,
} from '@/lib/services/products/mutations';
import { LeaveDialog } from '../components/leave-dialog';
import { StartCopy } from '../components/start-copy';
import { StartDrafts } from '../components/start-drafts';
import { StartName } from '../components/start-name';
import { StartStock, type StockPick } from '../components/start-stock';
import { useStartDraft } from '../lib/use-start-draft';

type View = 'home' | 'name' | 'copy';

const COPYING_TEXT = {
  title: '상품을 복사하고 있어요',
  description: '지금 나가도 복사한 상품은 작성중인 상품에 남아요.',
};

export function StartScreen() {
  const [view, setView] = useState<View>('home');
  const [leftView, setLeftView] = useState<View | null>(null);
  const [name, setName] = useState('');
  const [picks, setPicks] = useState<StockPick[]>([]);
  const start = useStartDraft(name.trim() !== '' || picks.length > 0);

  function goHome() {
    setLeftView(view);
    setView('home');
  }

  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-col gap-3 p-3 pt-6">
      <h1 className="mb-2 text-2xl font-bold">무엇을 팔까요?</h1>

      {view === 'name' && (
        <StartName
          start={start}
          name={name}
          onNameChange={setName}
          onBack={goHome}
        />
      )}

      {view === 'copy' && <StartCopy start={start} onBack={goHome} />}

      {view === 'home' && (
        <>
          <Can run={[useCreateMaster, useBulkUpsertVariantMatching]}>
            <Can anyOf={['inventory.stock.read']}>
              <StartStock
                start={start}
                picks={picks}
                onPicksChange={setPicks}
              />
            </Can>
          </Can>
          <div className="flex flex-wrap gap-2">
            <Can run={useCreateMaster}>
              <Button
                type="button"
                variant="outline"
                disabled={start.isLocked}
                autoFocus={leftView === 'name'}
                onClick={() => setView('name')}
              >
                재고 없이 새로 쓰기
              </Button>
            </Can>
            <Can run={useCopyMaster}>
              <Button
                type="button"
                variant="outline"
                disabled={start.isLocked}
                autoFocus={leftView === 'copy'}
                onClick={() => setView('copy')}
              >
                비슷한 상품 복사하기
              </Button>
            </Can>
          </div>
          <CanOpen screen="/mall/my-drafts">
            <StartDrafts />
          </CanOpen>
          <p className="text-sm text-gray-500">
            첫 글자를 쓰거나 고른 재고로 만들기 전에는 상품을 만들지 않아요.
          </p>
        </>
      )}

      <LeaveDialog guard={start.guard} {...(start.isCopying && COPYING_TEXT)} />
    </div>
  );
}
