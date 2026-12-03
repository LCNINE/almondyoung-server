import { CoreAddedLineMarks, isCoreAddedLine } from './core-added-line';

describe('isCoreAddedLine', () => {
  it('treats an exchange line as core-added', () => {
    expect(isCoreAddedLine({ exchangeReturnLineId: 'r1', extraSendReason: null })).toBe(true);
  });

  it('treats an extra-send line as core-added', () => {
    expect(isCoreAddedLine({ exchangeReturnLineId: null, extraSendReason: 'sample' })).toBe(true);
  });

  it('treats a channel line as not core-added', () => {
    expect(isCoreAddedLine({ exchangeReturnLineId: null, extraSendReason: null })).toBe(false);
  });

  it('throws when the marks were not selected', () => {
    expect(() => isCoreAddedLine({} as CoreAddedLineMarks)).toThrow(
      'sales order line was read without core-added marks',
    );
  });
});
