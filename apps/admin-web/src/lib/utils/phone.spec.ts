import { formatPhoneNumber } from './phone';

describe('formatPhoneNumber', () => {
  it('shows a Korean number in the domestic form', () => {
    expect(formatPhoneNumber('+821012345678')).toBe('010-1234-5678');
  });

  it('returns an empty string for a missing number', () => {
    expect(formatPhoneNumber(null)).toBe('');
    expect(formatPhoneNumber(undefined)).toBe('');
  });

  it('leaves a masked number as the server sent it instead of dropping the mask', () => {
    expect(formatPhoneNumber('+821*****3764')).toBe('+821*****3764');
  });
});
