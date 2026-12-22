import { flow } from 'fp-ts/function';
import { isEmpty, clone, cloneDeep, omit } from 'lodash';
import { increment } from '@/utils/increment';
import { assoc } from '@/common/fp';
import { ITableRow, ITableColumn } from '../types/Table.types';
import { GConstructor } from '@/common/types/Constructor';
import { FinancialSheetStructure } from './FinancialSheetStructure';
import { I18nService } from 'nestjs-i18n';
import { FinancialSheet } from './FinancialSheet';
import { getOwnAmountsNode } from './ownAmounts';

enum IROW_TYPE {
  TOTAL = 'TOTAL',
}

export const FinancialTable = <T extends GConstructor<FinancialSheet>>(
  Base: T,
) =>
  class extends flow(FinancialSheetStructure)(Base) {
    public readonly i18n: I18nService;

    /**
     * Table columns cell indexing.
     * @param   {ITableColumn[]} columns
     * @returns {ITableColumn[]}
     */
    public tableColumnsCellIndexing = (
      columns: ITableColumn[],
    ): ITableColumn[] => {
      const cellIndex = increment(-1);

      return this.mapNodesDeep(columns, (column) => {
        return isEmpty(column.children)
          ? assoc('cellIndex', cellIndex(), column)
          : column;
      });
    };

    /**
     * Appends a translated closing subtotal using the parent row's values.
     * A parent row with `ownCells` then shows those instead.
     */
    public addTotalRow = (
      node: ITableRow & { ownCells?: ITableRow['cells'] },
    ) => {
      const clonedNode = clone(node);
      delete clonedNode.ownCells;

      if (clonedNode.children) {
        const cells = cloneDeep(node.cells);
        cells[0].value = this.i18n.t('financial_sheet.total_row', {
          args: {
            value: cells[0].value,
          },
        });

        clonedNode.children.push({
          ...omit(clonedNode, 'children'),
          cells,
          rowTypes: [IROW_TYPE.TOTAL],
        });
      }
      if (node.ownCells) {
        clonedNode.cells = node.ownCells;
      }
      return clonedNode;
    };

    /** Adds closing subtotals throughout the table hierarchy. */
    public addTotalRows = (nodes: ITableRow[]) => {
      return this.mapNodesDeep(nodes, this.addTotalRow);
    };

    /**
     * Adds to a parent account's row the cells of what was posted to the parent
     * itself; they are blank when nothing was.
     */
    public withOwnAmountCells = <Node>(
      node: Node,
      mapNode: (node: Node) => ITableRow,
    ): ITableRow & { ownCells?: ITableRow['cells'] } => {
      const row = mapNode(node);
      const own = getOwnAmountsNode(
        node,
        (this as any).query.query.numberFormat,
      );
      if (!own) return row;

      const { cells } = mapNode(own.node);
      return {
        ...row,
        ownCells: own.isEmpty
          ? cells.map((cell, i) => (i ? { ...cell, value: '' } : cell))
          : cells,
      };
    };

    /** Maps a statement tree to table rows with closing subtotals for each group. */
    public mapStatementRows = <Node>(
      nodes: Node[],
      mapNode: (node: Node) => ITableRow,
      { ownAmounts = false }: { ownAmounts?: boolean } = {},
    ): ITableRow[] =>
      this.addTotalRows(
        this.mapNodesDeep(nodes, (node: Node) =>
          ownAmounts ? this.withOwnAmountCells(node, mapNode) : mapNode(node),
        ),
      );
  };
