import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { OrgHeader } from './public-layout';

describe('OrgHeader', () => {
  it('shows each address line on its own line, as text', () => {
    render(<OrgHeader name="Sample Co" address={'Sample Co\n1 Main St\n<b>x</b>'} />);
    const address = screen.getByText(/1 Main St/);
    expect(address.textContent).toBe('Sample Co\n1 Main St\n<b>x</b>');
    expect(address.className).toContain('whitespace-pre-line');
    expect(address.querySelector('b')).toBeNull();
  });
});
