'use client';

import { useState, type ComponentProps } from 'react';
import { Copy, Package, PencilLine, type LucideIcon } from 'lucide-react';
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

type View = 'home' | 'stock' | 'name' | 'copy';

const COPYING_TEXT = {
  title: '상품을 복사하고 있어요',
  description: '지금 나가도 복사한 상품은 작성중인 상품에 남아요.',
};

function WayCard({
  icon: Icon,
  title,
  description,
  ...props
}: {
  icon: LucideIcon;
  title: string;
  description: string;
} & Omit<ComponentProps<'button'>, 'title'>) {
  return (
    <button
      type="button"
      className="flex flex-1 cursor-pointer flex-col items-start gap-2 rounded-lg border bg-background p-5 text-left outline-none hover:border-[#1c84c6] hover:bg-gray-50 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
      {...props}
    >
      <Icon aria-hidden className="size-8 text-gray-700" strokeWidth={1.5} />
      <span className="text-base font-bold">{title}</span>
      <span className="text-sm text-gray-500">{description}</span>
    </button>
  );
}

export function StartScreen() {
  const [view, setView] = useState<View>('home');
  const [leftView, setLeftView] = useState<View | null>(null);
  const [name, setName] = useState('');
  const [isNameFilled, setIsNameFilled] = useState(false);
  const [picks, setPicks] = useState<StockPick[]>([]);
  const start = useStartDraft(name.trim() !== '' || picks.length > 0);
  const canLeaveName =
    !start.isLocked &&
    (name.trim() === '' || isNameFilled || start.creating.status === 'failed');

  function goHome() {
    setLeftView(view);
    setView('home');
  }

  function toCardProps(target: View) {
    return {
      disabled: start.isLocked,
      autoFocus: leftView === target,
      onClick: () => setView(target),
    };
  }

  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-col gap-3 p-3 pt-6">
      {view !== 'home' && (view !== 'name' || canLeaveName) && (
        <Button
          type="button"
          variant="ghost"
          className="self-start text-gray-600"
          disabled={start.isLocked}
          onClick={goHome}
        >
          ← 방법 다시 고르기
        </Button>
      )}

      {view === 'stock' && (
        <StartStock
          start={start}
          picks={picks}
          onPicksChange={setPicks}
          onWriteName={(text) => {
            setName(text);
            setIsNameFilled(true);
            setView('name');
          }}
        />
      )}

      {view === 'name' && (
        <StartName
          start={start}
          name={name}
          isFilled={isNameFilled}
          onNameChange={setName}
          onTouch={() => setIsNameFilled(false)}
        />
      )}

      {view === 'copy' && <StartCopy start={start} />}

      {view === 'home' && (
        <>
          <h1 className="mb-2 text-2xl font-bold">상품을 어떻게 등록할까요?</h1>
          <div className="flex flex-col gap-3 md:flex-row">
            <Can run={[useCreateMaster, useBulkUpsertVariantMatching]}>
              <Can anyOf={['inventory.stock.read']}>
                <WayCard
                  icon={Package}
                  title="창고에 있는 상품"
                  description="재고를 고르면 이름과 옵션이 채워져요."
                  {...toCardProps('stock')}
                />
              </Can>
            </Can>
            <Can run={useCreateMaster}>
              <WayCard
                icon={PencilLine}
                title="창고에 없는 상품"
                description="이름부터 직접 써요."
                {...toCardProps('name')}
              />
            </Can>
            <Can run={useCopyMaster}>
              <WayCard
                icon={Copy}
                title="비슷한 상품 복사"
                description="파는 상품을 복사해서 고쳐요."
                {...toCardProps('copy')}
              />
            </Can>
          </div>
          <CanOpen screen="/mall/my-drafts">
            <StartDrafts />
          </CanOpen>
        </>
      )}

      <LeaveDialog guard={start.guard} {...(start.isCopying && COPYING_TEXT)} />
    </div>
  );
}
