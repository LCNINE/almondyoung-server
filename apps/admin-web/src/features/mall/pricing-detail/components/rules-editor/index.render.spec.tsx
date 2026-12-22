/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import type { PricingRuleResponseDto, PricingRulesResponseDto } from '@/lib/types/dto/products';
import { RulesEditor } from './index';

const rule = (over: Partial<PricingRuleResponseDto>): PricingRuleResponseDto => ({
  id: 'r-1',
  layer: 'base_price',
  order: 1,
  scopeType: 'all_variants',
  scopeTargetIds: null,
  operationType: 'override',
  operationValue: 20000,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

describe('RulesEditor', () => {
  it('saves the base and membership rules as edited', () => {
    const rules: PricingRulesResponseDto = {
      basePriceRules: [rule({})],
      membershipPriceRules: [rule({ id: 'r-2', layer: 'membership_price', operationValue: 18000 })],
    };
    const onSave = jest.fn();

    render(
      <RulesEditor
        rules={rules}
        readonly={false}
        canSave
        isSaving={false}
        isDeleting={false}
        optionGroups={[]}
        variantOptions={[]}
        priceTargets={[]}
        onSave={onSave}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    expect(onSave).toHaveBeenCalledWith({
      basePriceRules: [expect.objectContaining({ layer: 'base_price', operationValue: 20000 })],
      membershipPriceRules: [expect.objectContaining({ layer: 'membership_price', operationValue: 18000 })],
    });
  });

  it('warns about variants without a base price and still saves', () => {
    const onSave = jest.fn();

    render(
      <RulesEditor
        rules={{
          basePriceRules: [rule({ scopeType: 'with_option', scopeTargetIds: ['red'] })],
          membershipPriceRules: [],
        }}
        readonly={false}
        canSave
        isSaving={false}
        isDeleting={false}
        optionGroups={[]}
        variantOptions={[]}
        priceTargets={[
          { id: 'v-red', optionValueIds: ['red'] },
          { id: 'v-blue', optionValueIds: ['blue'] },
        ]}
        onSave={onSave}
      />,
    );
    expect(screen.getByText('판매가가 없는 옵션이 1개 있어요. 저장은 되지만 판매를 시작할 수 없어요.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    expect(onSave).toHaveBeenCalled();
  });

  it('says so when the options could not be loaded, and stays quiet while loading', () => {
    const editor = (priceTargets: 'loading' | 'error') => (
      <RulesEditor
        rules={{ basePriceRules: [], membershipPriceRules: [] }}
        readonly={false}
        canSave
        isSaving={false}
        isDeleting={false}
        optionGroups={[]}
        variantOptions={[]}
        priceTargets={priceTargets}
        onSave={jest.fn()}
      />
    );
    const { rerender } = render(editor('loading'));
    expect(screen.queryByText(/판매가/)).toBeNull();

    rerender(editor('error'));
    expect(screen.getByText('옵션을 불러오지 못해 판매가를 확인하지 못했어요.')).toBeTruthy();
  });
});
