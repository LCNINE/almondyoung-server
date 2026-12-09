'use client';

import type { ReactNode } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useController, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_FORM_TABLE,
  LIST_INPUT,
} from '@/components/common/list-styles';
import { ListDialog } from '@/features/order/history/components/list/list-dialog';
import type {
  ManualOrderVendor,
  ManualOrderVendorInput,
} from '@/lib/api/domains/orders/order-inputs.client';
import { getServerDenyMessage } from '@/lib/api/server-error';
import {
  useManualOrderVendorCategories,
  useSaveManualOrderVendor,
} from '@/lib/services/orders/order-inputs';
import { cn } from '@/lib/utils/ui';
import { HelpTip } from '../input-ui';
import { describeSaveError } from '../lib/manual-order';
import { siteOf } from '../vendor-sites';
import { SiteSelect } from './site-select';
import {
  changedOf,
  draftOf,
  vendorSchema,
  type VendorDraft,
} from './vendor-form';

const FORM_ID = 'vendor-form';
const INVALID = 'border-[#b3261e]';

type FieldName = Exclude<keyof VendorDraft, 'site' | 'isActive'>;

/** 판매처추가와 수정 */
export function VendorDialog({
  vendor,
  onClose,
}: {
  vendor: ManualOrderVendor | null;
  onClose: () => void;
}) {
  const saveVendor = useSaveManualOrderVendor();
  const categories = useManualOrderVendorCategories();
  const form = useForm<VendorDraft, unknown, ManualOrderVendorInput>({
    resolver: zodResolver<VendorDraft, unknown, ManualOrderVendorInput>(
      vendorSchema
    ),
    defaultValues: draftOf(vendor),
  });
  const { register, control, setError } = form;
  const { errors, dirtyFields } = form.formState;
  const { field: site } = useController({ control, name: 'site' });

  const submit = form.handleSubmit(async (data) => {
    try {
      // 창을 연 뒤 지워진 분류는 화면에 보이는 대로 미분류로 저장한다
      const removed = categories.data?.every(
        ({ id }) => id !== data.categoryId
      );
      const shown = removed ? { ...data, categoryId: null } : data;

      await saveVendor.mutateAsync(
        vendor
          ? { id: vendor.id, data: changedOf(shown, dirtyFields) }
          : { id: null, data: shown }
      );
      toast.success('판매처를 저장했습니다.');
      onClose();
    } catch (error) {
      const { kind: reason, message } = describeSaveError(error);

      if (reason === 'duplicate') {
        setError('name', { message }, { shouldFocus: true });

        return;
      }

      void categories.refetch();
      setError('root', {
        message: getServerDenyMessage(error, '판매처를 저장하지 못했습니다.'),
      });
    }
  });

  const field = (name: FieldName, className: string) => ({
    ...register(name),
    id: `vendor-${name}`,
    'aria-invalid': errors[name] ? true : undefined,
    'aria-describedby': errors[name] ? `vendor-${name}-error` : undefined,
    className: cn(LIST_INPUT, className, errors[name] && INVALID),
  });

  return (
    <ListDialog
      title={vendor ? '판매처 수정' : '판매처추가'}
      className="sm:max-w-[720px]"
      locked={saveVendor.isPending}
      onClose={onClose}
      footer={
        <>
          {errors.root && (
            <p role="alert" className="w-full text-center text-[#b3261e]">
              {errors.root.message}
            </p>
          )}
          <button
            type="submit"
            form={FORM_ID}
            className={LIST_BUTTON_PRIMARY}
            disabled={saveVendor.isPending}
          >
            {saveVendor.isPending ? '저장 중' : vendor ? '수정' : '등록'}
          </button>
          <button
            type="button"
            className={LIST_BUTTON}
            disabled={saveVendor.isPending}
            onClick={onClose}
          >
            닫기
          </button>
        </>
      }
    >
      <form id={FORM_ID} noValidate onSubmit={(e) => void submit(e)}>
        <Group title="판매처 정보">
          <Row
            label="판매처 분류"
            name="categoryId"
            help={
              <>
                판매처 분류를 정하면 주문입력에서 분류별로 볼 수 있습니다.
                <br />
                분류 추가와 이름 수정은 판매처 분류 관리에서 합니다.
              </>
            }
          >
            <select
              key={categories.data ? 'loaded' : 'loading'}
              {...field('categoryId', 'w-[300px] max-w-full')}
            >
              <option value="">선택 안 함</option>
              {!categories.data && vendor?.categoryId && (
                <option value={vendor.categoryId}>불러오는 중</option>
              )}
              {categories.data?.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
            {categories.isError && (
              <p className="pt-1 text-[11px] text-[#b3261e]">
                분류를 불러오지 못했습니다.{' '}
                <button
                  type="button"
                  className="underline"
                  onClick={() => void categories.refetch()}
                >
                  다시 시도
                </button>
              </p>
            )}
          </Row>
          <Row
            label="판매처 사이트"
            name="site"
            error={errors.site?.message}
            required
          >
            <SiteSelect
              id="vendor-site"
              ref={site.ref}
              value={site.value}
              invalid={errors.site !== undefined}
              onChange={site.onChange}
            />
          </Row>
          <Row
            label="판매처명"
            name="name"
            error={errors.name?.message}
            required
          >
            <input
              autoFocus
              maxLength={100}
              {...field('name', 'w-[300px] max-w-full')}
            />
          </Row>
          <Row label="자체판매처코드" name="code" error={errors.code?.message}>
            <input maxLength={50} {...field('code', 'w-[140px]')} />
          </Row>
          <Row label="수수료율" name="feeRate" error={errors.feeRate?.message}>
            <span className="flex items-center gap-1">
              <input
                inputMode="decimal"
                maxLength={6}
                {...field('feeRate', 'w-[100px] text-right')}
              />
              %
            </span>
          </Row>
          <Row label="메모" name="memo" error={errors.memo?.message}>
            <textarea
              maxLength={2000}
              {...field('memo', 'h-[80px] w-full resize-none py-1')}
            />
          </Row>
          <Row
            label="로그인 아이디"
            name="loginId"
            error={errors.loginId?.message}
          >
            <input
              maxLength={100}
              autoComplete="off"
              {...field('loginId', 'w-[200px]')}
            />
          </Row>
          <Row
            label="바로가기 주소"
            name="siteUrl"
            error={errors.siteUrl?.message}
          >
            <input
              maxLength={500}
              placeholder={(site.value && siteOf(site.value).url) || 'https://'}
              {...field('siteUrl', 'w-full')}
            />
            <p className="pt-1 text-[11px] text-[#666]">
              비우면 사이트 기본 주소로 엽니다.
            </p>
          </Row>
          <Row label="사용 여부" name="isActive">
            <label className="flex items-center gap-1">
              <input
                id="vendor-isActive"
                type="checkbox"
                {...register('isActive')}
              />
              사용
            </label>
          </Row>
        </Group>

        <Group title="주문 / CS">
          <Fixed label="중복체크방법" value="이 판매처 주문번호" />
        </Group>
        <Group title="배송 / 송장 출력">
          <Fixed label="송장출력 상품명 표시여부" value="상품명 보임" />
          <Fixed label="송장출력 수량 표시여부" value="수량 표시함" />
          <Fixed label="판매처 주요 창고" value="송장 출력에서 정함" />
        </Group>
        <Group title="해외배송">
          <Fixed label="해외특송" value="사용안함" />
        </Group>
      </form>
    </ListDialog>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-3">
      <h3 className="pb-1.5 text-[13px] font-bold text-[#00427a]">{title}</h3>
      <table className={cn(LIST_FORM_TABLE, '[&_th]:w-[180px]')}>
        <tbody>{children}</tbody>
      </table>
    </section>
  );
}

function Row({
  label,
  name,
  error,
  required = false,
  help,
  children,
}: {
  label: string;
  name: keyof VendorDraft;
  error?: string;
  required?: boolean;
  help?: ReactNode;
  children: ReactNode;
}) {
  return (
    <tr>
      <th>
        <span className="flex items-center justify-between gap-2">
          <label htmlFor={`vendor-${name}`}>
            {label}
            {required && <span className="ml-1 text-[#d00000]">*</span>}
          </label>
          {help && <HelpTip label={label}>{help}</HelpTip>}
        </span>
      </th>
      <td>
        {children}
        {error && (
          <p
            id={`vendor-${name}-error`}
            role="alert"
            className="pt-1 text-[11px] text-[#b3261e]"
          >
            {error}
          </p>
        )}
      </td>
    </tr>
  );
}

/** 지금은 바꿀 수 없는 값 */
function Fixed({ label, value }: { label: string; value: string }) {
  return (
    <tr>
      <th>{label}</th>
      <td>
        <select
          aria-label={label}
          disabled
          title="지금은 바꿀 수 없습니다."
          className={cn(
            LIST_INPUT,
            'w-[200px] cursor-not-allowed bg-[#f4f4f4] text-[#707070]'
          )}
        >
          <option>{value}</option>
        </select>
      </td>
    </tr>
  );
}
