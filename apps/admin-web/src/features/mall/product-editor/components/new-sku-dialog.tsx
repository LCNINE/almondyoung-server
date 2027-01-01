'use client';

import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import { BlockedNote } from '@/components/auth/blocked-note';
import { usePermissionReadOnly } from '@/components/auth/permission-read-only-context';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import type { SkuResponseDto } from '@/lib/types/dto/inventory';
import { DeliveryProfileSelect } from '../../../inventory/skus/components/sku-form-dialog/delivery-profile-select';
import { DirectSupplierSelect } from '../../../inventory/skus/components/sku-form-dialog/direct-supplier-select';
import { requiresDeliveryProfile } from '../../../inventory/skus/lib/delivery-profile-requirement';
import type { ProductOptionGroupFormRow } from '../../products-detail/components/options/product-options-model';
import type { NewSkuRequest } from '../lib/save-plan';
import type { CreateSkusResult } from '../lib/use-editor-save';
import { useHoldReopen } from '../lib/hold-reopen';
import type { EditorRow } from '../model/editor-row';
import {
  isSameName,
  matchRows,
  matchTaken,
  toSkuName,
  type NamedOptions,
  type NamedSku,
  type RowMatch,
  type RowScope,
} from '../model/match-sku';
import {
  NEW_SKU_LIMIT,
  STOCK_TYPES,
  findNewSkuGap,
  toNewSku,
  type NewSkuValues,
  type TakenName,
} from '../model/new-sku';
import { isUnlinked } from '../model/stock-links';
import { RequiredMark } from './editor-card';
import { HELD_REASONS } from './editor-header';
import { LinkConfirm } from './link-confirm';
import { StockLookup } from './stock-lookup';

const SHOWN = 3;

type Target = { rowKey: string; name: string };

type TakenTarget = Target & { skus: NamedSku[] };

const UNKNOWN =
  '재고가 만들어졌는지 아직 알 수 없어요. 다시 확인을 눌러 주세요.';

type Actions = {
  onCreate: (requests: NewSkuRequest[]) => Promise<CreateSkusResult>;
  onLink: (skus: ReadonlyMap<string, NamedSku>) => void;
  onClose: () => void;
};

type Props = Actions & {
  isLive?: boolean;
  rowKey: string | null;
  scope: RowScope;
  productName: string;
  groups: ProductOptionGroupFormRow[];
  rows: EditorRow[];
};

const LINK_LATER = '연결은 쇼핑몰에 반영할 때 시작돼요.';

export function explainResult(result: CreateSkusResult): string {
  const describeCreated = (count: number) => `새 재고 ${count}개를 만들었어요.`;

  switch (result.status) {
    case 'created':
      return describeCreated(result.count);
    case 'partial':
      return `${result.count > 0 ? `${describeCreated(result.count)} ` : ''}만들었는지 확인하지 못한 재고가 ${result.missing.length}개 있어요.\n${result.missing.join('\n')}`;
    case 'taken':
      return '이미 같은 이름의 재고가 있어서 만들지 않았어요.';
    case 'changed':
      return '그 사이 옵션이 바뀌어서 만들지 않았어요. 표를 확인해 주세요.';
    case 'unknown':
      return UNKNOWN;
    case 'unchecked':
      return `이름이 같은 재고가 있는지 확인하지 못해서 만들지 않았어요. ${result.reason}`;
    case 'refused':
      return `재고를 만들지 못했어요. ${result.reason}`;
    case 'notSaved':
      return `${
        result.held
          ? HELD_REASONS[result.held]
          : '바꾼 내용을 저장하지 못했어요.'
      } 그래서 재고를 만들지 않았어요.`;
  }
}

function describeNames(names: string[]): string {
  const others = names.length - SHOWN;

  return `${names.slice(0, SHOWN).join(', ')}${others > 0 ? ` 외 ${others}개` : ''}`;
}

function TakenNotice({
  names,
  match: { single, unclear },
  disabled,
  onLink,
}: {
  names: string[];
  match: RowMatch;
  disabled: boolean;
  onLink: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-2 rounded-md bg-gray-100 p-3 text-sm"
    >
      <p className="font-semibold">이미 같은 이름의 재고가 있어요.</p>
      <p className="break-words">{describeNames(names)}</p>
      {unclear.length > 0 && (
        <p>
          {unclear.length}개는 어느 재고인지 하나로 정할 수 없어요. 표에서 직접
          골라 주세요.
        </p>
      )}
      {single.size > 0 && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={onLink}
        >
          {single.size > 1
            ? `이 재고 ${single.size}개에 연결하기`
            : '이 재고에 연결하기'}
        </Button>
      )}
    </div>
  );
}

function NewSkuForm({
  productName,
  groups,
  rows,
  initial,
  single,
  stale = false,
  note,
  onCreate,
  onLink,
  onClose,
  onSending,
}: Actions &
  NamedOptions & {
    initial: Target[];
    single: boolean;
    stale?: boolean;
    note?: ReactNode;
    onSending: (sending: boolean) => void;
  }) {
  useHoldReopen();
  const blockedReason = usePermissionReadOnly();
  const nameId = useId();
  const typeName = useId();
  const profileId = useId();
  const supplierId = useId();
  const [name, setName] = useState(initial[0]?.name ?? '');
  const [values, setValues] = useState<NewSkuValues>({
    stockType: 'physical',
    deliveryProfileId: '',
    directSupplierId: '',
  });
  const [taken, setTaken] = useState<TakenTarget[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<Target[] | null>(null);
  const locked = sent !== null;
  const unknown = locked && !sending;
  const blocked = sending || (stale && !locked) || blockedReason !== null;
  const takenByKey = new Map(taken.map(({ rowKey, skus }) => [rowKey, skus]));
  const targets =
    sent ??
    (single
      ? initial.map((target) => ({ ...target, name }))
      : initial.filter(({ rowKey }) => !takenByKey.has(rowKey)));
  const count = targets.length;
  const match = matchTaken({ productName, groups, rows }, takenByKey);
  const waitingKeys = new Set([
    ...match.single.keys(),
    ...match.unclear.map((row) => row.key),
  ]);
  const waiting = taken.filter(({ rowKey }) => waitingKeys.has(rowKey));

  function change(next: Partial<NewSkuValues>) {
    setValues((current) => ({ ...current, ...next }));
    setError(null);
  }

  function rename(name: string) {
    setName(name);
    setTaken([]);
    setError(null);
  }

  function acceptTaken(names: TakenName[]) {
    const found = targets.flatMap((target): TakenTarget[] => {
      const same = names.find(({ name }) => isSameName(name, target.name));

      return same ? [{ ...target, skus: same.skus }] : [];
    });

    setTaken((current) => (single ? found : [...current, ...found]));
  }

  async function create() {
    const result = await onCreate(
      targets.map(({ rowKey, name }) => ({
        rowKey,
        sku: toNewSku(name, values),
      }))
    );

    if (result.status !== 'unknown') {
      setSent(null);
    }

    if (result.status === 'taken') {
      acceptTaken(result.taken);

      return;
    }

    const message = explainResult(result);

    if (result.status === 'created') {
      toast.success(message);
      onClose();
    } else if (result.status === 'changed') {
      toast.error(message);
      onClose();
    } else {
      setError(message);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();

    if (blocked) {
      return;
    }

    const gap = findNewSkuGap(
      targets.map(({ name }) => name),
      values
    );
    setError(gap);

    if (gap) {
      return;
    }

    setSent(targets);
    setSending(true);
    onSending(true);
    await create();
    setSending(false);
    onSending(false);
  }

  function link(skus: ReadonlyMap<string, NamedSku>) {
    onLink(skus);
    setConfirming(false);

    if (single || (count === 0 && match.unclear.length === 0)) {
      onClose();
    }
  }

  if (confirming) {
    return (
      <LinkConfirm
        rows={rows}
        skus={match.single}
        backLabel="뒤로"
        disabled={stale || blockedReason !== null}
        onLink={link}
        onBack={() => setConfirming(false)}
      />
    );
  }

  if (count === 0 && waiting.length === 0 && !sending) {
    return (
      <Notice onClose={onClose}>
        <p>새로 만들 재고가 없어요.</p>
        {note}
      </Notice>
    );
  }

  if (count > NEW_SKU_LIMIT) {
    return (
      <Notice onClose={onClose}>
        <p role="alert">
          만들 재고가 {count}개예요. 한 번에 {NEW_SKU_LIMIT}개까지 만들 수
          있어요.
        </p>
        {note}
      </Notice>
    );
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => void handleSubmit(event)}
    >
      {single ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor={nameId} className="gap-0">
            재고 이름
            <RequiredMark />
          </Label>
          <Input
            id={nameId}
            value={name}
            autoComplete="off"
            disabled={locked}
            onChange={(event) => rename(event.target.value)}
          />
        </div>
      ) : (
        count > 0 && (
          <div className="text-sm">
            <p className="font-semibold">만들 재고 {count}개</p>
            <ul className="mt-1 text-gray-500">
              {targets.slice(0, SHOWN).map(({ rowKey, name }) => (
                <li key={rowKey} className="break-words">
                  {name}
                </li>
              ))}
              {count > SHOWN && <li>외 {count - SHOWN}개</li>}
            </ul>
          </div>
        )
      )}
      {waiting.length > 0 && (
        <TakenNotice
          names={waiting.map(({ name }) => name)}
          match={match}
          disabled={locked || blockedReason !== null}
          onLink={() => setConfirming(true)}
        />
      )}
      {note}
      {count > 0 && (
        <>
          <fieldset disabled={locked} className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">
              재고 유형
              <RequiredMark />
            </legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {STOCK_TYPES.map(({ value, label, hint }) => (
                <label
                  key={value}
                  className="flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2.5 text-sm hover:bg-gray-50 has-[:checked]:border-[#1c84c6]"
                >
                  <input
                    type="radio"
                    name={typeName}
                    value={value}
                    checked={values.stockType === value}
                    className="mt-0.5 size-4 accent-[#1c84c6]"
                    onChange={() => change({ stockType: value })}
                  />
                  <span>
                    <span className="font-semibold">{label}</span>
                    <span className="block text-xs text-gray-500">{hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset disabled={locked} className="contents">
            {requiresDeliveryProfile(values.stockType) && (
              <div className="flex flex-col gap-2">
                <Label htmlFor={profileId} className="gap-0">
                  배송 프로필
                  <RequiredMark />
                </Label>
                <DeliveryProfileSelect
                  id={profileId}
                  value={values.deliveryProfileId}
                  emptyLabel="선택하세요"
                  onChange={(deliveryProfileId) =>
                    change({ deliveryProfileId })
                  }
                />
              </div>
            )}
            {values.stockType === 'drop_shipped' && (
              <div className="flex flex-col gap-2">
                <Label htmlFor={supplierId} className="gap-0">
                  직배 입점사
                  <RequiredMark />
                </Label>
                <DirectSupplierSelect
                  id={supplierId}
                  value={values.directSupplierId}
                  emptyLabel="선택하세요"
                  onChange={(directSupplierId) => change({ directSupplierId })}
                />
              </div>
            )}
          </fieldset>
          {requiresDeliveryProfile(values.stockType) && (
            <p className="text-sm text-gray-500">
              수량은 0개로 시작하고, 입고하면 늘어요.
            </p>
          )}
        </>
      )}
      {error && (
        <p
          role="alert"
          className="text-sm text-destructive whitespace-pre-line"
        >
          {error}
        </p>
      )}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={sending}
          onClick={onClose}
        >
          {count > 0 ? '취소' : '닫기'}
        </Button>
        {count > 0 && (
          <Button type="submit" disabled={blocked}>
            {sending && <Spinner size="sm" />}
            {unknown && '다시 확인'}
            {!unknown &&
              (single ? '만들고 연결하기' : `${count}개 만들고 연결하기`)}
          </Button>
        )}
      </DialogFooter>
    </form>
  );
}

function Notice({
  children,
  onClose,
}: {
  children: ReactNode;
  onClose: () => void;
}) {
  return (
    <>
      <div className="flex flex-col gap-2 text-sm">{children}</div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          닫기
        </Button>
      </DialogFooter>
    </>
  );
}

function BulkForm({
  productName,
  groups,
  rows,
  scope,
  skus,
  stale,
  ...actions
}: Omit<Props, 'rowKey'> & {
  skus: SkuResponseDto[];
  stale: boolean;
  onSending: (sending: boolean) => void;
}) {
  const { none, single, unclear } = matchRows(
    { productName, groups, rows, scope: scope.keys },
    skus
  );
  const similar = single.size + unclear.length;
  const off = rows.filter(
    (row) => scope.keys.has(row.key) && !row.active && isUnlinked(row)
  ).length;
  const note = (similar > 0 || off > 0) && (
    <div className="text-sm text-gray-500">
      {similar > 0 && <p>이름이 같은 재고가 있는 옵션 {similar}개는 뺐어요.</p>}
      {off > 0 && <p>판매 안 함으로 둔 옵션 {off}개는 뺐어요.</p>}
    </div>
  );

  return (
    <NewSkuForm
      {...actions}
      productName={productName}
      groups={groups}
      rows={rows}
      single={false}
      stale={stale}
      initial={none.map((row) => ({
        rowKey: row.key,
        name: toSkuName(productName, row, groups),
      }))}
      note={note}
    />
  );
}

export function NewSkuDialog({ rowKey, ...props }: Props) {
  const { scope, productName, groups, rows, isLive, onClose } = props;
  const [sending, setSending] = useState(false);
  const blockedReason = usePermissionReadOnly();
  const [row] = useState(() => rows.find(({ key }) => key === rowKey));

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending) {
          onClose();
        }
      }}
    >
      <DialogContent
        showCloseButton={!sending}
        className="max-h-[90vh] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>
            {row ? '새 재고 만들기' : '없는 재고 만들기'}
          </DialogTitle>
          <DialogDescription>
            {row
              ? `${row.label || '이 상품'}에 연결할 재고예요. 만든 재고는 되돌리기로 없앨 수 없어요.`
              : `${scope.text} 중 재고가 없는 옵션마다 하나씩 만들고 연결해요. 만든 재고는 되돌리기로 없앨 수 없어요.`}
            {isLive && ` ${LINK_LATER}`}
          </DialogDescription>
        </DialogHeader>
        <BlockedNote reason={blockedReason} />
        {row ? (
          <NewSkuForm
            {...props}
            single
            initial={[
              { rowKey: row.key, name: toSkuName(productName, row, groups) },
            ]}
            onSending={setSending}
          />
        ) : (
          <StockLookup productName={productName}>
            {(skus, stale) => (
              <BulkForm
                {...props}
                skus={skus}
                stale={stale}
                onSending={setSending}
              />
            )}
          </StockLookup>
        )}
      </DialogContent>
    </Dialog>
  );
}
