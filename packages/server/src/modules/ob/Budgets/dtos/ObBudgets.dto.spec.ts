import { BadRequestException } from '@nestjs/common';
import { ValidationPipe } from '@/common/pipes/ClassValidation.pipe';
import { snakeToCamel } from '@/common/interceptors/serialize.interceptor';
import { SaveBudgetGridDto } from './ObBudgets.dto';

// Goes through the real global pipe (whitelist: true): a property without a
// class-validator decorator is stripped, which once dropped every amount.
describe('SaveBudgetGridDto', () => {
  const pipe = new ValidationPipe();
  const metadata = { type: 'body', metatype: SaveBudgetGridDto } as const;
  const save = (body: unknown) =>
    pipe.transform(snakeToCamel(body), metadata) as Promise<SaveBudgetGridDto>;

  it('keeps string and number amounts of every cell', async () => {
    const dto = await save({
      subdivision_id: 3,
      cells: [
        { account_id: 10, period: '2026-01-01', amount: '100.00' },
        { account_id: 10, period: '2026-02-01', amount: 50 },
        { account_id: 10, period: '2026-03-01', amount: '' },
      ],
    });
    expect(dto.subdivisionId).toBe(3);
    expect(dto.cells.map((c) => [c.accountId, c.period, c.amount])).toEqual([
      [10, '2026-01-01', '100.00'],
      [10, '2026-02-01', 50],
      [10, '2026-03-01', ''],
    ]);
  });

  it('keeps camelCase payloads as sent', async () => {
    const dto = await save({
      cells: [{ accountId: 7, period: '2026-01-01', amount: '1000' }],
    });
    expect(dto.cells[0].amount).toBe('1000');
  });

  it.each([[undefined], [null], [{}], [[1]], [true]])(
    'rejects a cell amount of %p',
    async (amount) => {
      await expect(
        save({ cells: [{ accountId: 7, period: '2026-01-01', amount }] }),
      ).rejects.toBeInstanceOf(BadRequestException);
    },
  );
});
