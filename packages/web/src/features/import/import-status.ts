/** Per-step status for the hub badges, kept for this browser session only (sessionStorage). */
import type { QboResource, StepStatus } from './types';

const KEY = 'evenbooks.import.status';

export type StatusMap = Partial<Record<QboResource, StepStatus>>;

export function readStatuses(): StatusMap {
  try {
    const raw = globalThis.sessionStorage?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as StatusMap) : {};
  } catch {
    return {};
  }
}

export function writeStatus(resource: QboResource, status: StepStatus): void {
  try {
    const current = readStatuses();
    // A later check doesn't hide that the step was imported.
    if (status.state === 'checked' && current[resource]?.state === 'imported') return;
    globalThis.sessionStorage?.setItem(KEY, JSON.stringify({ ...current, [resource]: status }));
  } catch {
    // Storage full or blocked: the badge just stays as it was.
  }
}

export function statusLabel(status: StepStatus | undefined): string {
  if (!status) return 'Not started';
  return status.state === 'checked' ? 'Checked' : `Imported ${status.count}`;
}
