import { useEffect, useState, type ReactNode } from 'react';
import type { Product } from '@/data/types';
import { useCan } from '@/lib/permissions';
import { ProductFormDialog } from './ProductFormDialog';

/**
 * "+ Add new" for a Product/service picker on a document line. The new item is made in the item dialog that opens
 * over the form (so nothing typed is lost), and is put on that line once the product list has it.
 * `addNew` is undefined when the role may not create items, so the picker offers no such choice.
 */
export function useAddProduct(
  products: Product[],
  pick: (lineIndex: number, productId: string) => void,
): { addNew: ((lineIndex: number) => void) | undefined; dialog: ReactNode } {
  const mayCreate = useCan()('Item', 'Create');
  const [line, setLine] = useState<number | null>(null);
  const [pending, setPending] = useState<{ line: number; id: string } | null>(null);

  useEffect(() => {
    if (pending && products.some((p) => p.id === pending.id)) {
      pick(pending.line, pending.id);
      setPending(null);
    }
  }, [pending, products, pick]);

  const dialog = (
    <ProductFormDialog
      open={line !== null}
      onOpenChange={(o) => {
        if (!o) setLine(null);
      }}
      item={null}
      onSaved={(id) => {
        if (line !== null) setPending({ line, id });
      }}
    />
  );
  return { addNew: mayCreate ? setLine : undefined, dialog };
}
