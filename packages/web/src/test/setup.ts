import '@testing-library/jest-dom/vitest';
import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

// jsdom does not implement scrollTo; TanStack Router's scroll restoration calls it on navigation and jsdom
// prints a "Not implemented" stack trace to stderr. Stub it so test output stays clean.
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

afterEach(() => {
  cleanup();
  localStorage.clear();
});
