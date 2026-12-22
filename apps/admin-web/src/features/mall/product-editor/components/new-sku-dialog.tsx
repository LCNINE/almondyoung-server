'use client';

import {
  useId,
  useState,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
} from 'react';
import { toast } from 'sonner';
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
import { useDeliveryProfiles, useSuppliers } from '@/lib/services/inventory';
import type { SkuResponseDto } from '@/lib/types/dto/inventory';
import { directDeliverySuppliers } from '@/lib/utils/direct-delivery-suppliers';
import { requiresDeliveryProfile } from '../../../inventory/skus/lib/delivery-profile-requirement';
import type { ProductOptionGroupFormRow } from '../../products-detail/components/options/product-options-model';
import { explainSkuError, readSkusByName } from '../lib/find-skus';
import type { NewSkuRequest } from '../lib/save-plan';
import type { CreateSkusResult } from '../lib/use-editor-save';
import type { EditorRow } from '../model/editor-row';
import {
  isSameName,
  matchRows,
  toSkuName,
  type NamedSku,
} from '../model/match-sku';
import {
  NEW_SKU_LIMIT,
  STOCK_TYPES,
  findNewSkuGap,
  toNewSku,
  type NewSkuValues,
} from '../model/new-sku';
import { isUnlinked } from '../model/stock-links';
import { RequiredMark } from './editor-card';
import { HELD_REASONS } from './editor-header';
import { StockLookup } from './stock-lookup';

const SHOWN = 3;

type Target = { rowKey: string; name: string };

type Duplicate = Target & { skus: SkuResponseDto[] };

type Actions = {
  onCreate: (requests: NewSkuRequest[]) => Promise<CreateSkusResult>;
  onLink: (skus: ReadonlyMap<string, NamedSku>) => void;
  onClose: () => void;
};

type Props = Actions & {
  rowKey: string | null;
  productName: string;
  groups: ProductOptionGroupFormRow[];
  rows: EditorRow[];
};

function explainResult(result: CreateSkusResult): string {
  switch (result.status) {
    case 'created':
      return `새 재고 ${result.count}개를 만들고 연결했어요.`;
    case 'conflict':
      return '그 사이 재고가 연결된 옵션이 있어서 이번에는 만들지 않았어요. 표에 지금 연결을 넣었어요.';
    case 'changed':
      return '그 사이 옵션이 바뀌어서 만들지 않았어요. 표를 확인해 주세요.';
    case 'unread':
      return '새 재고가 만들어졌는지 확인하지 못했어요. 표 위에서 다시 확인해 주세요.';
    case 'notCreated':
      return '재고를 만들지 못했어요. 다시 눌러 주세요.';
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

function Choice({
  label,
  empty,
  options,
  loading,
  failed,
  ...props
}: Omit<ComponentProps<'select'>, 'id'> & {
  label: string;
  empty: string;
  options: { id: string; name: string }[];
  loading: boolean;
  failed: boolean;
}) {
  const id = useId();

  function describe(): string | null {
    if (loading) {
      return '불러오고 있어요.';
    }

    if (failed) {
      return `${label} 목록을 불러오지 못했어요.`;
    }

    return options.length === 0 ? empty : null;
  }

  const status = describe();

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id} className="gap-0">
        {label}
        <RequiredMark />
      </Label>
      <select
        id={id}
        className="h-9 w-full cursor-pointer rounded-md border border-input bg-white px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        {...props}
      >
        <option value="">골라 주세요</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
      {status && <p className="text-sm text-gray-500">{status}</p>}
    </div>
  );
}

function ProfileChoice(props: { value: string; onPick: (id: string) => void }) {
  const { data, isLoading, isError } = useDeliveryProfiles();

  return (
    <Choice
      label="배송 프로필"
      empty="배송 프로필이 없어요. 재고관리에서 먼저 만들어 주세요."
      options={data ?? []}
      loading={isLoading}
      failed={isError}
      value={props.value}
      onChange={(event) => props.onPick(event.target.value)}
    />
  );
}

function SupplierChoice(props: {
  value: string;
  onPick: (id: string) => void;
}) {
  const { data, isLoading, isError } = useSuppliers({
    isDirectDelivery: true,
    limit: 100,
  });

  return (
    <Choice
      label="직배 입점사"
      empty="직배 입점사가 없어요. 공급사 화면에서 먼저 등록해 주세요."
      options={directDeliverySuppliers(data?.data)}
      loading={isLoading}
      failed={isError}
      value={props.value}
      onChange={(event) => props.onPick(event.target.value)}
    />
  );
}

function DuplicateNotice({
  duplicates,
  single,
  onLink,
}: {
  duplicates: Duplicate[];
  single: boolean;
  onLink: (skus: ReadonlyMap<string, NamedSku>) => void;
}) {
  const [first] = duplicates;
  const linkable = duplicates.filter(({ skus }) => skus.length === 1);

  if (single) {
    return (
      <div role="alert" className="rounded-md bg-gray-100 p-3 text-sm">
        <p className="font-semibold">이름이 같은 재고가 이미 있어요.</p>
        <ul className="mt-2 flex flex-col gap-2">
          {first.skus.map((sku) => (
            <li key={sku.id} className="flex items-center gap-3">
              <span className="min-w-0 flex-1 break-words">
                {sku.name}
                <span className="block text-xs text-gray-500">{sku.code}</span>
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onLink(new Map([[first.rowKey, sku]]))}
              >
                이 재고에 연결하기
              </Button>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-2 rounded-md bg-gray-100 p-3 text-sm"
    >
      <p>
        <span className="font-semibold">
          이름이 같은 재고가 이미 있는 옵션이 {duplicates.length}개예요.
        </span>{' '}
        이 옵션은 새로 만들지 않아요.
      </p>
      {linkable.length > 0 && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() =>
            onLink(
              new Map(linkable.map(({ rowKey, skus: [sku] }) => [rowKey, sku]))
            )
          }
        >
          있는 재고 {linkable.length}개에 연결하기
        </Button>
      )}
    </div>
  );
}

function NewSkuForm({
  initial,
  single,
  searchName,
  note,
  onCreate,
  onLink,
  onClose,
  onSending,
}: Actions & {
  initial: Target[];
  single: boolean;
  searchName: string;
  note?: ReactNode;
  onSending: (sending: boolean) => void;
}) {
  const nameId = useId();
  const typeName = useId();
  const [targets, setTargets] = useState(initial);
  const [values, setValues] = useState<NewSkuValues>({
    stockType: 'physical',
    deliveryProfileId: '',
    directSupplierId: '',
  });
  const [duplicates, setDuplicates] = useState<Duplicate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const count = targets.length;

  function change(next: Partial<NewSkuValues>) {
    setValues((current) => ({ ...current, ...next }));
    setError(null);
  }

  function rename(name: string) {
    setTargets(([target]) => [{ ...target, name }]);
    setDuplicates([]);
    setError(null);
  }

  async function findDuplicates(): Promise<Duplicate[]> {
    const skus = await readSkusByName(single ? targets[0].name : searchName);

    return targets.flatMap((target) => {
      const same = skus.filter((sku) => isSameName(sku.name, target.name));

      return same.length > 0 ? [{ ...target, skus: same }] : [];
    });
  }

  async function create() {
    let found: Duplicate[];

    try {
      found = await findDuplicates();
    } catch (reason) {
      setError(
        `이름이 같은 재고가 있는지 확인하지 못해서 만들지 않았어요. ${explainSkuError(reason)}`
      );

      return;
    }

    if (found.length > 0) {
      const taken = new Set(found.map(({ rowKey }) => rowKey));
      setDuplicates(found);

      if (!single) {
        setTargets(targets.filter(({ rowKey }) => !taken.has(rowKey)));
      }

      return;
    }

    const result = await onCreate(
      targets.map(({ rowKey, name }) => ({
        rowKey,
        sku: toNewSku(name, values),
      }))
    );
    const message = explainResult(result);

    if (result.status === 'created') {
      toast.success(message);
      onClose();
    } else if (['conflict', 'changed', 'unread'].includes(result.status)) {
      toast.error(message);
      onClose();
    } else {
      setError(message);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();

    if (sending) {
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

    setSending(true);
    onSending(true);
    await create();
    setSending(false);
    onSending(false);
  }

  function link(skus: ReadonlyMap<string, NamedSku>) {
    onLink(skus);

    if (single || count === 0) {
      onClose();
    } else {
      setDuplicates([]);
    }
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
            value={targets[0].name}
            autoComplete="off"
            disabled={sending}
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
      {duplicates.length > 0 && (
        <DuplicateNotice
          duplicates={duplicates}
          single={single}
          onLink={link}
        />
      )}
      {note}
      {count > 0 && (
        <>
          <fieldset disabled={sending} className="flex flex-col gap-2">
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
          <fieldset disabled={sending} className="contents">
            {requiresDeliveryProfile(values.stockType) && (
              <ProfileChoice
                value={values.deliveryProfileId}
                onPick={(deliveryProfileId) => change({ deliveryProfileId })}
              />
            )}
            {values.stockType === 'drop_shipped' && (
              <SupplierChoice
                value={values.directSupplierId}
                onPick={(directSupplierId) => change({ directSupplierId })}
              />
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
        <p role="alert" className="text-sm text-destructive">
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
          <Button type="submit" disabled={sending}>
            {sending && <Spinner size="sm" />}
            {single ? '만들고 연결하기' : `${count}개 만들고 연결하기`}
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
  skus,
  ...actions
}: Omit<Props, 'rowKey'> & {
  skus: SkuResponseDto[];
  onSending: (sending: boolean) => void;
}) {
  const [{ none, similar, off }] = useState(() => {
    const { none, single, unclear } = matchRows(
      { productName, groups, rows },
      skus
    );

    return {
      none,
      similar: single.size + unclear.length,
      off: rows.filter((row) => !row.active && isUnlinked(row)).length,
    };
  });
  const note = (similar > 0 || off > 0) && (
    <div className="text-sm text-gray-500">
      {similar > 0 && <p>이름이 같은 재고가 있는 옵션 {similar}개는 뺐어요.</p>}
      {off > 0 && <p>판매 안 함으로 둔 옵션 {off}개는 뺐어요.</p>}
    </div>
  );

  if (none.length === 0) {
    return (
      <Notice onClose={actions.onClose}>
        <p>새로 만들 재고가 없어요.</p>
        {note}
      </Notice>
    );
  }

  if (none.length > NEW_SKU_LIMIT) {
    return (
      <Notice onClose={actions.onClose}>
        <p role="alert">
          만들 재고가 {none.length}개예요. 한 번에 {NEW_SKU_LIMIT}개까지 만들 수
          있어요.
        </p>
        {note}
      </Notice>
    );
  }

  return (
    <NewSkuForm
      {...actions}
      single={false}
      searchName={productName}
      initial={none.map((row) => ({
        rowKey: row.key,
        name: toSkuName(productName, row, groups),
      }))}
      note={note}
    />
  );
}

export function NewSkuDialog({ rowKey, ...props }: Props) {
  const { productName, groups, rows, onClose } = props;
  const [sending, setSending] = useState(false);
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
              : '재고가 없는 옵션마다 하나씩 만들고 연결해요. 만든 재고는 되돌리기로 없앨 수 없어요.'}
          </DialogDescription>
        </DialogHeader>
        {row ? (
          <NewSkuForm
            {...props}
            single
            searchName={productName}
            initial={[
              { rowKey: row.key, name: toSkuName(productName, row, groups) },
            ]}
            onSending={setSending}
          />
        ) : (
          <StockLookup productName={productName}>
            {(skus) => (
              <BulkForm {...props} skus={skus} onSending={setSending} />
            )}
          </StockLookup>
        )}
      </DialogContent>
    </Dialog>
  );
}
