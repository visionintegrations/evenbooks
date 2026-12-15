import { describe, expect, it } from 'vitest';
import { HUBS, RAIL } from './nav';
import { GEAR_COLUMNS } from './GearMenu';

const links = () => [...RAIL, ...HUBS.flatMap((h) => h.links)];

describe('navigation clean-up (M8 P9a)', () => {
  it('has no planned (placeholder) entries left in the rail or hubs', () => {
    expect(links().filter((l) => l.planned)).toEqual([]);
  });

  it('drops the entries ruled out for 1.0', () => {
    const labels = links().map((l) => l.label);
    for (const gone of ['Bookmarks', 'All apps', 'Receipts', 'My accountant'])
      expect(labels).not.toContain(gone);
  });

  it('points the Gear at the real pages', () => {
    const gear = Object.fromEntries(GEAR_COLUMNS.flatMap((c) => c.items).map((i) => [i.label, i.to]));
    expect(gear['Classes and locations']).toBe('/classes');
    expect(gear['Audit log']).toBe('/reports/audit-log');
    expect(gear['Export data']).toBe('/export');
    expect(gear['All lists']).toBe('/lists');
    expect(gear.Tags).toBeUndefined();
  });
});
