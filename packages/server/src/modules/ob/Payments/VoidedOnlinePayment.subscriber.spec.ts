import {
  appendReviewReason,
  PAYMENT_VOIDED_REVIEW_REASON,
  VoidedOnlinePaymentSubscriber,
} from './VoidedOnlinePayment.subscriber';

/**
 * Evenbooks: voiding a Payment Received that was paid online leaves the money at the provider.
 * The online payment is flagged for review (no automatic refund); the void itself is A1's.
 */
type Row = Record<string, any>;

function fakeTrx(tables: { intents: Row[]; refunds?: Row[] }) {
  const updates: { id: number; patch: Row }[] = [];
  const trx: any = (table: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    const rows = () =>
      (table === 'ob_payment_intents'
        ? tables.intents
        : (tables.refunds ?? [])
      ).filter((r) => filters.every((f) => f(r)));
    const b: any = {
      where: (w: Row) => {
        filters.push((r) => Object.entries(w).every(([k, v]) => r[k] === v));
        return b;
      },
      whereIn: (col: string, vals: unknown[]) => {
        filters.push((r) => vals.includes(r[col]));
        return b;
      },
      select: async () => rows(),
      first: async () => rows()[0],
      update: async (patch: Row) => {
        for (const r of rows()) {
          updates.push({ id: r.id, patch });
          Object.assign(r, patch);
        }
        return rows().length;
      },
    };
    return b;
  };
  return { trx, updates };
}

const auditLog = { record: jest.fn(async () => undefined) };
const sub = new VoidedOnlinePaymentSubscriber(auditLog as any);
const voided = (
  trx: any,
  type = 'PaymentReceive',
  documentId = 7,
  cause?: 'provider_refund',
) =>
  sub.onDocumentVoided({
    descriptor: { type },
    documentId,
    trx,
    cause,
  } as any);

describe('VoidedOnlinePaymentSubscriber', () => {
  beforeEach(() => auditLog.record.mockClear());

  it('flags the succeeded online payment of a voided Payment Received for review', async () => {
    const intents = [
      {
        id: 3,
        payment_received_id: 7,
        status: 'succeeded',
        needs_review: false,
        review_reason: null,
      },
    ];
    const { trx, updates } = fakeTrx({ intents });
    await voided(trx);
    expect(updates).toHaveLength(1);
    expect(intents[0].needs_review).toBe(true);
    expect(intents[0].review_reason).toBe(PAYMENT_VOIDED_REVIEW_REASON);
    expect(PAYMENT_VOIDED_REVIEW_REASON).toBe(
      'payment voided; refund at provider not issued',
    );
    // Status stays: the money is still at the provider.
    expect(intents[0].status).toBe('succeeded');
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'online_payment_flagged_payment_voided',
        subjectId: 7,
        trx,
      }),
    );
  });

  it('keeps an earlier review reason and adds the void reason', async () => {
    const intents = [
      {
        id: 3,
        payment_received_id: 7,
        status: 'succeeded',
        needs_review: true,
        review_reason: 'overpaid',
      },
    ];
    const { trx } = fakeTrx({ intents });
    await voided(trx);
    expect(intents[0].review_reason).toBe(
      `overpaid; ${PAYMENT_VOIDED_REVIEW_REASON}`,
    );
  });

  it('does not flag a void made by a provider refund (explicit cause)', async () => {
    const intents = [
      {
        id: 3,
        payment_received_id: 7,
        status: 'refunding',
        needs_review: false,
      },
    ];
    const { trx, updates } = fakeTrx({ intents });
    await voided(trx, 'PaymentReceive', 7, 'provider_refund');
    expect(updates).toHaveLength(0);
    expect(intents[0].needs_review).toBe(false);
    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('flags a manual void made while an app refund is still refunding', async () => {
    const intents = [
      {
        id: 3,
        payment_received_id: 7,
        status: 'refunding',
        needs_review: false,
        review_reason: null,
      },
    ];
    const refunds = [{ id: 1, intent_id: 3, status: 'pending' }];
    const { trx, updates } = fakeTrx({ intents, refunds });
    await voided(trx);
    expect(updates).toHaveLength(1);
    expect(intents[0].needs_review).toBe(true);
    expect(intents[0].review_reason).toBe(PAYMENT_VOIDED_REVIEW_REASON);
    // The in-flight refund keeps its status; only the flag is added.
    expect(intents[0].status).toBe('refunding');
  });

  it('rejects when the audit write throws, so the void rolls back', async () => {
    const intents = [
      {
        id: 3,
        payment_received_id: 7,
        status: 'succeeded',
        needs_review: false,
        review_reason: null,
      },
    ];
    const { trx } = fakeTrx({ intents });
    auditLog.record.mockImplementationOnce(async () => {
      throw new Error('audit down');
    });
    await expect(voided(trx)).rejects.toThrow('audit down');
  });

  it('ignores other documents and payments without an online payment', async () => {
    const intents = [
      {
        id: 3,
        payment_received_id: 7,
        status: 'refunded',
        needs_review: false,
      },
    ];
    const { trx, updates } = fakeTrx({ intents });
    await voided(trx, 'SaleInvoice');
    await voided(trx, 'PaymentReceive', 99);
    await voided(trx);
    expect(updates).toHaveLength(0);
    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('ignores a tenant without the online payments tables', async () => {
    const b: any = {
      where: () => b,
      whereIn: () => b,
      select: async () => {
        throw Object.assign(
          new Error("Table 'db.ob_payment_intents' doesn't exist"),
          { code: 'ER_NO_SUCH_TABLE' },
        );
      },
    };
    const trx: any = () => b;
    await expect(voided(trx)).resolves.toBeUndefined();
  });

  describe('appendReviewReason', () => {
    it('joins an earlier reason and skips a reason already present', () => {
      expect(appendReviewReason(null, 'b c')).toBe('b c');
      expect(appendReviewReason('a', 'b c')).toBe('a; b c');
      expect(appendReviewReason('a; b c', 'b c')).toBe('a; b c');
    });

    it('trims to 100 characters at a word boundary, keeping the newest reason', () => {
      const earlier =
        'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima';
      const out = appendReviewReason(earlier, PAYMENT_VOIDED_REVIEW_REASON);
      expect(out.length).toBeLessThanOrEqual(100);
      expect(out.endsWith(PAYMENT_VOIDED_REVIEW_REASON)).toBe(true);
      // Starts on a whole word of the earlier reason, not mid-word.
      const firstWord = out.split(' ')[0];
      expect(earlier.split(' ')).toContain(firstWord);
    });
  });
});
