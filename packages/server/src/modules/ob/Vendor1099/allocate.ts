/**
 * Evenbooks M7-3a: splits an amount in cents over weights by the largest
 * remainder method, so the parts always sum exactly to the amount. Ties go to
 * the earlier weight. All arithmetic is BigInt (no floats).
 */
export function allocateCents(amount: bigint, weights: bigint[]): bigint[] {
  const total = weights.reduce((s, w) => s + (w > 0n ? w : 0n), 0n);
  if (amount === 0n || total === 0n) return weights.map(() => 0n);
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;

  const parts = weights.map((w) => {
    const weight = w > 0n ? w : 0n;
    const product = abs * weight;
    return { floor: product / total, remainder: product % total };
  });
  let left = abs - parts.reduce((s, p) => s + p.floor, 0n);
  const order = parts
    .map((p, i) => ({ i, r: p.remainder, w: weights[i] }))
    .filter((p) => p.w > 0n)
    .sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of order) {
    if (left === 0n) break;
    parts[i].floor += 1n;
    left -= 1n;
  }
  return parts.map((p) => (negative ? -p.floor : p.floor));
}
