import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CodeField, RecoveryCodesPanel } from './two-step-parts';

function CodeHarness({ onComplete }: { onComplete: (c: string) => void }) {
  const [value, setValue] = useState('');
  return <CodeField id="c" value={value} onChange={setValue} onComplete={onComplete} />;
}

describe('<CodeField />', () => {
  it('keeps digits only and submits itself at the sixth digit', async () => {
    const user = userEvent.setup();
    const onComplete = vi.fn();
    render(<CodeHarness onComplete={onComplete} />);
    const input = screen.getByLabelText('6-digit code');
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(input).toHaveAttribute('autocomplete', 'one-time-code');
    await user.type(input, '12a34 5');
    expect(input).toHaveValue('12345');
    expect(onComplete).not.toHaveBeenCalled();
    await user.type(input, '6');
    expect(onComplete).toHaveBeenCalledWith('123456');
  });

  it('submits a pasted code with spaces', async () => {
    const user = userEvent.setup();
    const onComplete = vi.fn();
    render(<CodeHarness onComplete={onComplete} />);
    await user.click(screen.getByLabelText('6-digit code'));
    await user.paste('654 321');
    expect(onComplete).toHaveBeenCalledWith('654321');
  });
});

function CodesHarness({ onDone }: { onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  return (
    <RecoveryCodesPanel
      codes={['aaaa-bbbb', 'cccc-dddd']}
      saved={saved}
      onSavedChange={setSaved}
      onDone={onDone}
    />
  );
}

describe('<RecoveryCodesPanel />', () => {
  // The Radix checkbox measures itself with ResizeObserver, which jsdom lacks.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;

  it('lists every code and keeps Done disabled until the person confirms they saved them', async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<CodesHarness onDone={onDone} />);
    const list = screen.getByRole('list', { name: 'Recovery codes' });
    expect(list).toHaveTextContent('aaaa-bbbb');
    expect(list).toHaveTextContent('cccc-dddd');
    const done = screen.getByRole('button', { name: 'Done' });
    expect(done).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /I saved my recovery codes/ }));
    expect(done).toBeEnabled();
    await user.click(done);
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
