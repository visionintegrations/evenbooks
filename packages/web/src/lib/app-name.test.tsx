import { afterEach, describe, expect, it } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { DEFAULT_APP_NAME, getAppName, setAppName } from './app-name';
import { AppName } from '@/components/brand/AppName';
import { recoveryCodesFileName, recoveryCodesText } from '@/lib/auth/two-step';
import { checkAppName } from '@/features/system/AppNameSection';

afterEach(() => setAppName(null));

describe('program name', () => {
  it('defaults, follows the setting, sets the document title and goes back', () => {
    expect(getAppName()).toBe(DEFAULT_APP_NAME);
    render(<AppName />);
    expect(screen.getByText('Evenbooks')).toBeTruthy();
    act(() => setAppName('Acme Books'));
    expect(screen.getByText('Acme Books')).toBeTruthy();
    expect(document.title).toBe('Acme Books');
    act(() => setAppName('  '));
    expect(getAppName()).toBe('Evenbooks');
  });

  it('names the recovery-code text and file', () => {
    expect(recoveryCodesText(['a'], undefined, new Date(), 'Acme Books')).toContain(
      'Acme Books recovery codes',
    );
    expect(recoveryCodesFileName('Acme Books')).toBe('acme-books-recovery-codes.txt');
  });

  it('checks a name like the server', () => {
    expect(checkAppName('Acme')).toBeNull();
    for (const bad of ['', '  ', 'x'.repeat(41), 'a\nb', '<b>']) expect(checkAppName(bad)).not.toBeNull();
  });
});
