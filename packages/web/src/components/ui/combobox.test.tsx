import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Combobox } from './combobox';

const options = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
];

describe('Combobox blur timer', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('clears the pending blur timer on unmount', () => {
    vi.useFakeTimers();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { unmount } = render(<Combobox options={options} value="a" onChange={() => {}} ariaLabel="Pick" />);
    const input = screen.getByRole('combobox', { name: 'Pick' });
    fireEvent.change(input, { target: { value: 'Be' } });
    const setSpy = vi.spyOn(globalThis, 'setTimeout');
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    fireEvent.blur(input);
    const call = setSpy.mock.calls.findIndex(([, ms]) => ms === 120);
    expect(call).toBeGreaterThanOrEqual(0);
    const blurTimer = setSpy.mock.results[call]!.value;
    const before = vi.getTimerCount();

    unmount();
    // The blur timer must not be left to fire after the component (and, in a test run, jsdom) is gone.
    expect(clearSpy).toHaveBeenCalledWith(blurTimer);
    expect(vi.getTimerCount()).toBeLessThan(before);
    expect(() => act(() => vi.advanceTimersByTime(500))).not.toThrow();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('still reverts typed text to the selection after blur', () => {
    vi.useFakeTimers();
    render(<Combobox options={options} value="a" onChange={() => {}} ariaLabel="Pick" />);
    const input = screen.getByRole('combobox', { name: 'Pick' });
    fireEvent.change(input, { target: { value: 'Be' } });
    expect(input).toHaveValue('Be');
    fireEvent.blur(input);
    act(() => vi.advanceTimersByTime(119));
    expect(input).toHaveValue('Be');
    act(() => vi.advanceTimersByTime(1));
    expect(input).toHaveValue('Alpha');
  });

  it('keeps one pending blur timer when blurred twice', () => {
    vi.useFakeTimers();
    render(<Combobox options={options} value="a" onChange={() => {}} ariaLabel="Pick" />);
    const input = screen.getByRole('combobox', { name: 'Pick' });
    fireEvent.change(input, { target: { value: 'Be' } });
    const before = vi.getTimerCount();
    fireEvent.blur(input);
    fireEvent.blur(input);
    expect(vi.getTimerCount()).toBe(before + 1);
  });
});

describe('Combobox with thousands of options', () => {
  const many = Array.from({ length: 3000 }, (_, i) => ({ value: String(i), label: `Vendor ${i}` }));

  it('draws the first 100, says how many more there are, and finds the rest by typing', () => {
    const onChange = vi.fn();
    render(<Combobox options={many} value="" onChange={onChange} ariaLabel="Pick" />);
    const input = screen.getByRole('combobox', { name: 'Pick' });
    fireEvent.click(input);
    expect(screen.getAllByRole('option')).toHaveLength(100);
    expect(screen.getByText('2,900 more. Type to narrow the list.')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'Vendor 2999' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.queryByText(/more\. Type to narrow/)).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('2999');
  });

  it('puts an exact name first when more names contain it than are drawn', () => {
    const lees = Array.from({ length: 150 }, (_, i) => ({ value: String(i), label: `Ashlee ${i}` }));
    render(
      <Combobox
        options={[...lees, { value: 'p', label: 'Lee Park' }, { value: 'x', label: 'Lee' }]}
        value=""
        onChange={() => {}}
        ariaLabel="Pick"
      />,
    );
    fireEvent.change(screen.getByRole('combobox', { name: 'Pick' }), { target: { value: 'Lee' } });
    const drawn = screen.getAllByRole('option').map((o) => o.textContent);
    expect(drawn.slice(0, 2)).toEqual(['Lee', 'Lee Park']);
  });
});
