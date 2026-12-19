type Row = Record<string, any>;

const isBlank = (value: unknown) => String(value ?? '').trim() === '';

/**
 * The further lines of a document may leave its vendor or customer blank. Such
 * a row gets the one of the nearest row above with the same document number, so
 * its bill or invoice is looked up for the right vendor or customer.
 */
export const inheritParty = (
  rows: Row[],
  numberKey: string,
  partyKey: string,
): Row[] => {
  const parties = new Map<string, unknown>();

  return rows.map((row) => {
    if (isBlank(row[numberKey])) return row;

    const number = String(row[numberKey]).trim();
    if (!isBlank(row[partyKey])) {
      parties.set(number, row[partyKey]);
      return row;
    }
    return parties.has(number)
      ? { ...row, [partyKey]: parties.get(number) }
      : row;
  });
};
