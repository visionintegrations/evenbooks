/**
 * Money movement data seam (M8 P2), kept apart from `data/source.ts` like the banking seam. `moneyDs()` picks the
 * sample-data mock or the engine at call time, exactly like `ds()`.
 */
import { mockMoney } from '@/mocks/money';
import { isSampleData } from '../source';
import { engineMoney } from './engine';
import type {
  BankDeposit,
  BankDepositInput,
  CardCredit,
  CardCreditInput,
  Transfer,
  TransferInput,
  UndepositedItem,
} from './types';

export interface MoneySource {
  /** Payments, sales receipts and customer deposits waiting in Undeposited Funds, oldest first. */
  undepositedItems(): Promise<UndepositedItem[]>;
  bankDeposit(id: string): Promise<BankDeposit>;
  saveBankDeposit(input: BankDepositInput): Promise<BankDeposit>;
  /** Reverses the deposit and puts its items back in Undeposited Funds; the document stays, marked voided. */
  voidBankDeposit(id: string): Promise<BankDeposit>;
  transfer(id: string): Promise<Transfer>;
  /** Transfer or credit card payment, by `kind`. */
  saveTransfer(input: TransferInput): Promise<Transfer>;
  voidTransfer(id: string): Promise<Transfer>;
  cardCredit(id: string): Promise<CardCredit>;
  saveCardCredit(input: CardCreditInput): Promise<CardCredit>;
  voidCardCredit(id: string): Promise<CardCredit>;
}

export function moneyDs(): MoneySource {
  return isSampleData() ? mockMoney : engineMoney;
}
