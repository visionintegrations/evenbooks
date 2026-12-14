import { allocateCents } from './allocate';

describe('M7-3a largest-remainder allocation', () => {
  it('spreads 100.00 over three equal lines and sums exactly', () => {
    const parts = allocateCents(10000n, [1000n, 1000n, 1000n]);
    expect(parts).toEqual([3334n, 3333n, 3333n]);
    expect(parts.reduce((a, b) => a + b, 0n)).toBe(10000n);
  });

  it('allocates in proportion to the weights', () => {
    // 500.00 over a 600 / 400 bill.
    expect(allocateCents(50000n, [600000n, 400000n])).toEqual([30000n, 20000n]);
  });

  it('gives the leftover cents to the largest remainders, ties to the first', () => {
    const parts = allocateCents(100n, [1n, 1n, 1n, 1n, 1n, 1n, 1n]);
    expect(parts.reduce((a, b) => a + b, 0n)).toBe(100n);
    expect(parts).toEqual([15n, 15n, 14n, 14n, 14n, 14n, 14n]);
  });

  it('handles zero weights and an all-zero bill', () => {
    expect(allocateCents(1000n, [0n, 500n])).toEqual([0n, 1000n]);
    expect(allocateCents(1000n, [0n, 0n])).toEqual([0n, 0n]);
    expect(allocateCents(0n, [5n, 5n])).toEqual([0n, 0n]);
  });

  it('keeps the sign of a negative amount', () => {
    const parts = allocateCents(-10000n, [1n, 1n, 1n]);
    expect(parts).toEqual([-3334n, -3333n, -3333n]);
  });
});
