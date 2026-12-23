import * as matchers from '@testing-library/jest-dom/matchers';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { primeClassicFeatures } from '@/data/engine/classic-features';
import { DEMO_SESSION, setSession } from '@/lib/auth/session';

// Extend this package's own `expect`. `@testing-library/jest-dom/vitest` imports whichever `vitest` the
// workspace hoists, which can be another major than ours, and then every DOM matcher is missing.
expect.extend(matchers);

// jsdom does not implement scrollTo; TanStack Router's scroll restoration calls it on navigation and jsdom
// prints a "Not implemented" stack trace to stderr. Stub it so test output stays clean.
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

// P10a: document saves read the company's classic features once; tests start with them off so stubbed engines
// see only the calls they expect. Tests of that read call `resetClassicFeatures()` first.
beforeEach(() => primeClassicFeatures());

// Screens read the fixtures only in a demo session (never when signed out), so tests start in one. Tests of the
// engine or of signed-out pages set their own session.
beforeEach(() => setSession(DEMO_SESSION));

afterEach(() => {
  cleanup();
  localStorage.clear();
});
