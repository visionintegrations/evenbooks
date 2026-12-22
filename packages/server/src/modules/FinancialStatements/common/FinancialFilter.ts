import { GConstructor } from '@/common/types/Constructor';
import { isEmpty } from 'lodash';
import { FinancialSheet } from './FinancialSheet';
import { isAllZero } from './ownAmounts';

export interface IFinancialNodeWithChildren {
  children?: IFinancialNodeWithChildren[];
}

export const FinancialFilter = <T extends GConstructor<FinancialSheet>>(
  Base: T,
) =>
  class extends Base {
    /**
     * Detarmines whether the given node has children.
     * @param {IFinancialNodeWithChildren} node
     * @returns {boolean}
     */
    public isNodeHasChildren = (node: IFinancialNodeWithChildren): boolean =>
      !isEmpty(node.children);

    /**
     * Detarmines whether the given node has an amount in any column. A row
     * dropped for a zero current amount would leave its comparison amounts in
     * the parent's own figures.
     * @param   {IBalanceSheetCommonNode} node
     * @returns {boolean}
     */
    public isNodeNoneZero = (node) => {
      return !isAllZero(node);
    };
  };
