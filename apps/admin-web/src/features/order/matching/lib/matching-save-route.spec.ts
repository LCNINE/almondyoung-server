import {
  pickCompositionRoute,
  shouldChangeStrategyForVoid,
  pickDefaultTab,
} from './matching-save-route';

describe('pickCompositionRoute', () => {
  it('routes pending (or unset) matchings to resolve', () => {
    expect(pickCompositionRoute('pending', 'm1')).toBe('resolve');
    expect(pickCompositionRoute(null, 'm1')).toBe('resolve');
    expect(pickCompositionRoute(undefined, 'm1')).toBe('resolve');
  });

  it('routes matched and ignored matchings to upsert', () => {
    expect(pickCompositionRoute('matched', 'm1')).toBe('upsert');
    expect(pickCompositionRoute('ignored', 'm1')).toBe('upsert');
  });

  it('routes lines without a matching row to upsert', () => {
    expect(pickCompositionRoute('pending')).toBe('upsert');
    expect(pickCompositionRoute(undefined, undefined)).toBe('upsert');
    expect(pickCompositionRoute(null, null)).toBe('upsert');
  });
});

describe('shouldChangeStrategyForVoid', () => {
  it('is true only for matched', () => {
    expect(shouldChangeStrategyForVoid('matched')).toBe(true);
  });

  it('is false for pending, ignored, null, and undefined', () => {
    expect(shouldChangeStrategyForVoid('pending')).toBe(false);
    expect(shouldChangeStrategyForVoid('ignored')).toBe(false);
    expect(shouldChangeStrategyForVoid(null)).toBe(false);
    expect(shouldChangeStrategyForVoid(undefined)).toBe(false);
  });
});

describe('pickDefaultTab', () => {
  it('defaults matched lines to manual', () => {
    expect(pickDefaultTab('matched')).toBe('manual');
  });

  it('defaults pending, ignored, null, and undefined to auto', () => {
    expect(pickDefaultTab('pending')).toBe('auto');
    expect(pickDefaultTab('ignored')).toBe('auto');
    expect(pickDefaultTab(null)).toBe('auto');
    expect(pickDefaultTab(undefined)).toBe('auto');
  });
});
