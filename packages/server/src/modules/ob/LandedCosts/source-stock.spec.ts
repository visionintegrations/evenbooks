import { exceedsDocumentAmount } from '@/modules/ob/Fx/document-amount';
import { isLandedCostCoveredByStock } from './source-stock';

const buy = (date: string, quantity: number, rate: number) => ({
  date,
  direction: 'IN',
  quantity,
  rate,
});
const sell = (date: string, quantity: number) => ({
  date,
  direction: 'OUT',
  quantity,
  rate: 20,
});
const move = (date: string, rate: number, transactionId = 99) => ({
  date,
  direction: 'IN',
  quantity: null,
  rate,
  transactionType: 'LandedCost',
  transactionId,
});
const isCovered = (...rows: object[]) =>
  isLandedCostCoveredByStock(rows as any, 99, (amount, value) =>
    exceedsDocumentAmount(amount, value, 'USD'),
  );

describe('isLandedCostCoveredByStock', () => {
  const [D1, D2, D3, D4] = ['01', '02', '03', '04'].map((d) => `2023-01-${d}`);

  it('takes up to the whole value of unsold stock', () => {
    expect(isCovered(buy(D1, 10, 10), move(D2, -100))).toBe(true);
    expect(isCovered(buy(D1, 10, 10), move(D2, -100.01))).toBe(false);
  });

  it('takes only the value of the units left when partly sold', () => {
    const rows = [buy(D1, 10, 10), sell(D2, 8)];

    expect(isCovered(...rows, move(D3, -100))).toBe(false);
    expect(isCovered(...rows, move(D3, -20.01))).toBe(false);
    expect(isCovered(...rows, move(D3, -20))).toBe(true);
  });

  it('takes nothing when sold out', () => {
    expect(isCovered(buy(D1, 10, 10), sell(D2, 10), move(D3, -1))).toBe(false);
  });

  it('counts later sales against a landed cost with an earlier date', () => {
    expect(isCovered(buy(D1, 10, 10), move(D2, -21), sell(D3, 8))).toBe(false);
    expect(isCovered(buy(D1, 10, 10), move(D2, -20), sell(D3, 8))).toBe(true);
  });

  it('does not count a purchase after the date of the landed cost', () => {
    const rows = [buy(D1, 10, 10), sell(D2, 8), move(D3, -50)];

    expect(isCovered(...rows, buy(D4, 10, 10))).toBe(false);
  });

  it('counts the landed costs already taken, also later ones', () => {
    expect(isCovered(buy(D1, 10, 10), move(D2, -60, 98), move(D3, -50))).toBe(
      false,
    );
    expect(
      isCovered(
        buy(D1, 10, 10),
        move(D2, -60),
        sell(D3, 5),
        move(D3, -50, 98),
        buy(D4, 10, 10),
      ),
    ).toBe(false);
  });

  it('ignores the order of the receipts of one date', () => {
    expect(isCovered(move(D1, -100), buy(D1, 10, 10))).toBe(true);
  });

  it('nets the part the source item receives itself', () => {
    const rows = [buy(D1, 10, 10), sell(D2, 10)];

    expect(isCovered(...rows, move(D3, 50), move(D3, -50))).toBe(true);
  });

  it('is not thrown off by the rounding of an average cost', () => {
    const rows = [buy(D1, 3, 33.333), sell(D2, 1)];

    expect(isCovered(...rows, move(D3, -66.67))).toBe(true);
    expect(isCovered(...rows, move(D3, -66.68))).toBe(false);
  });
});
