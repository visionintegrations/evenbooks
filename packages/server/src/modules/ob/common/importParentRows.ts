import { IModelMetaField2 } from '@/interfaces/Model';
import { addRowErrors } from './importRowErrors';

/**
 * Parents given by name in an import file, where the parent is another row of
 * the same file. The link travels with the parsed row under a symbol; the row
 * gets the id of its parent after the parent is created.
 */
const PARENT = Symbol('importParentRow');
const CREATED_ID = Symbol('importCreatedId');

interface ParentLink {
  key: string;
  column: string;
  name: string;
  row?: Row;
  rowNumber?: number;
}
type Row = Record<string | symbol, any>;

const normalize = (value: unknown) =>
  String(value ?? '')
    .trim()
    .toLowerCase();

const refuse = (row: Row, link: ParentLink, reason: string) =>
  addRowErrors(row, [
    {
      errorCode: 'ValidationError',
      errorMessage: `Column "${link.column}": ${reason}`,
    },
  ]);

/** Whether the parents of the row lead back to the row. */
const isInCycle = (row: Row): boolean => {
  const seen = new Set<Row>();
  let parent: Row | undefined = row[PARENT]?.row;
  while (parent && parent !== row && !seen.has(parent)) {
    seen.add(parent);
    parent = parent[PARENT]?.row;
  }
  return parent === row;
};

/** The field of a resource that refers to the resource itself, if any. */
export const parentFieldKey = (
  fields: Record<string, IModelMetaField2>,
  resource: string,
): string | undefined =>
  Object.keys(fields).find(
    (key) => (fields[key] as any).relationModel === resource,
  );

/** Keeps a parent name that the books do not have, to look it up in the file. */
export const setParentName = (
  row: Row,
  key: string,
  column: string,
  name: string,
): void => {
  row[PARENT] = { key, column, name } as ParentLink;
};

/**
 * Links the rows to their parent rows. `cells` are the rows as they are in the
 * file; a parent matches on any of the given fields.
 */
export const linkParentRows = (
  rows: Row[],
  cells: Row[],
  matchKeys: string[],
): void => {
  for (const row of rows) {
    const link: ParentLink | undefined = row[PARENT];
    if (!link) continue;

    const name = normalize(link.name);
    const found = rows.flatMap((_, index) =>
      matchKeys.some((key) => normalize(cells[index][key]) === name)
        ? [index]
        : [],
    );
    if (found.length === 1) {
      link.row = rows[found[0]];
      link.rowNumber = found[0] + 1;
    } else if (found.length > 1) {
      refuse(row, link, `"${link.name}" matches more than one record.`);
    } else {
      refuse(row, link, `nothing matches "${link.name}".`);
    }
  }
  rows.filter(isInCycle).forEach((row) => {
    const link: ParentLink = row[PARENT];
    refuse(
      row,
      link,
      `"${link.name}" is, through its own parents, a child of this row.`,
    );
  });
};

/** The rows with their index in the file, every parent before its children. */
export const parentsFirst = (rows: Row[]): [number, Row][] => {
  const indexes = new Map(rows.map((row, index) => [row, index]));
  const ordered = new Set<Row>();
  for (const row of rows) {
    const chain: Row[] = [];
    let next: Row | undefined = row;
    while (next && !ordered.has(next) && !chain.includes(next)) {
      chain.push(next);
      next = next[PARENT]?.row;
    }
    chain.reverse().forEach((item) => ordered.add(item));
  }
  return [...ordered].map((row) => [indexes.get(row), row]);
};

export const setCreatedId = (row: Row, created: unknown): void => {
  row[CREATED_ID] = (created as { id?: number } | undefined)?.id;
};

/** Sets the id of the parent row, or refuses the row when there is none. */
export const resolveParentRow = (row: Row): void => {
  const link: ParentLink | undefined = row[PARENT];
  // A row in a cycle, or whose parent matches nothing, has its error already.
  if (!link?.row) return;

  if (link.row[CREATED_ID]) {
    row[link.key] = link.row[CREATED_ID];
  } else if (!isInCycle(row)) {
    refuse(
      row,
      link,
      `"${link.name}" (row ${link.rowNumber}) was not imported.`,
    );
  }
};
