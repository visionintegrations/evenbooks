import { BillsValidators } from './BillsValidators.service';

describe('BillsValidators.validateBillNumberExists', () => {
  const build = (found: unknown[] = []) => {
    const query: any = {
      where: jest.fn().mockReturnThis(),
      onBuild: jest.fn().mockResolvedValue(found),
    };
    const billModel = () => ({ query: jest.fn(() => query) });
    const validators = new BillsValidators(
      billModel as any,
      null as any,
      null as any,
      null as any,
    );
    return { validators, query };
  };

  it('should compare the number as text when it arrives as a number', async () => {
    const { validators, query } = build();

    await validators.validateBillNumberExists(1, 1001 as any);

    expect(query.where).toHaveBeenCalledWith('bill_number', '1001');
  });
});
