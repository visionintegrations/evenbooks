import * as matchers from '@testing-library/jest-dom/matchers';
import { afterEach, expect, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

// Extend this package's own `expect`. `@testing-library/jest-dom/vitest` imports whichever `vitest` the
// workspace hoists, which can be another major than ours, and then every DOM matcher is missing.
expect.extend(matchers);

// jsdom does not implement scrollTo; TanStack Router's scroll restoration calls it on navigation and jsdom
// prints a "Not implemented" stack trace to stderr. Stub it so test output stays clean.
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

afterEach(() => {
  cleanup();
  localStorage.clear();
});
