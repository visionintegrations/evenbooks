import { ForbiddenException } from '@nestjs/common';
import { assertPrefillAllowed, assertSubdivisionAllowed } from './budgetAccess';

const ability = (...allowed: string[]) => ({
  can: (action: string, subject: string) =>
    allowed.includes(`${action}:${subject}`),
});

describe('budgetAccess', () => {
  describe('assertPrefillAllowed', () => {
    it('allows no pre-fill without any report ability', () => {
      expect(() => assertPrefillAllowed(ability(), null)).not.toThrow();
      expect(() => assertPrefillAllowed(ability(), undefined)).not.toThrow();
    });
    it('refuses a pre-fill without the P&L report ability', () => {
      expect(() => assertPrefillAllowed(ability(), 2026)).toThrow(
        ForbiddenException,
      );
      expect(() => assertPrefillAllowed(undefined, 2026)).toThrow(
        ForbiddenException,
      );
    });
    it('allows a pre-fill with the P&L report ability', () => {
      expect(() =>
        assertPrefillAllowed(ability('read-profit-loss:Report'), 2026),
      ).not.toThrow();
    });
  });

  describe('assertSubdivisionAllowed', () => {
    it('needs Customer view for customer subdivisions', () => {
      expect(() => assertSubdivisionAllowed(ability(), 'customer')).toThrow(
        ForbiddenException,
      );
      expect(() =>
        assertSubdivisionAllowed(ability('View:Customer'), 'customer'),
      ).not.toThrow();
    });
    it('does not gate other subdivisions', () => {
      ['none', 'class', 'location', undefined].forEach((s) =>
        expect(() =>
          assertSubdivisionAllowed(ability(), s as any),
        ).not.toThrow(),
      );
    });
  });
});
