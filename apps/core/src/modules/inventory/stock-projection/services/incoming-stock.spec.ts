import { incomingOf } from './incoming-stock';

const today = '2026-12-21';

describe('incomingOf', () => {
  it('prefers a manual date over an earlier purchase order but still counts its quantity', () => {
    expect(
      incomingOf({
        manual: [{ date: '2026-12-30', approximate: true }],
        arrivals: [{ date: '2026-12-24', quantity: 500, approximate: false }],
        today,
      }),
    ).toEqual({ incomingDate: '2026-12-30', incomingApproximate: true, incomingQuantity: 500 });
  });

  it('falls back to the arrival date once the manual date has passed', () => {
    expect(
      incomingOf({
        manual: [{ date: '2026-12-20', approximate: true }],
        arrivals: [{ date: '2026-12-24', quantity: 500, approximate: false }],
        today,
      }),
    ).toEqual({ incomingDate: '2026-12-24', incomingApproximate: false, incomingQuantity: 500 });
  });

  it('counts overdue arrivals without showing their date', () => {
    expect(
      incomingOf({ manual: [], arrivals: [{ date: '2026-12-20', quantity: 300, approximate: true }], today }),
    ).toEqual({ incomingDate: null, incomingApproximate: false, incomingQuantity: 300 });
  });

  it('adds undated purchase orders to a dated shipment', () => {
    expect(
      incomingOf({
        manual: [],
        arrivals: [
          { date: null, quantity: 100, approximate: false },
          { date: '2026-12-28', quantity: 200, approximate: true },
        ],
        today,
      }),
    ).toEqual({ incomingDate: '2026-12-28', incomingApproximate: true, incomingQuantity: 300 });
  });

  it('is approximate when any arrival on the chosen day is approximate', () => {
    expect(
      incomingOf({
        manual: [],
        arrivals: [
          { date: '2026-12-28', quantity: 1, approximate: false },
          { date: '2026-12-28', quantity: 2, approximate: true },
        ],
        today,
      }),
    ).toEqual({ incomingDate: '2026-12-28', incomingApproximate: true, incomingQuantity: 3 });
  });

  it('takes the earliest date from today on and ignores the approximation of later days', () => {
    expect(
      incomingOf({
        manual: [
          { date: '2026-12-25', approximate: true },
          { date: today, approximate: false },
        ],
        arrivals: [],
        today,
      }),
    ).toEqual({ incomingDate: today, incomingApproximate: false, incomingQuantity: 0 });
  });

  it('is empty when nothing is coming', () => {
    expect(incomingOf({ manual: [], arrivals: [], today })).toEqual({
      incomingDate: null,
      incomingApproximate: false,
      incomingQuantity: 0,
    });
  });
});
