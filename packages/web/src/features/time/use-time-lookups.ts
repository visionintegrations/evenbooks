/** Names and picker options the time screens share: workers, customers/projects and services. */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ComboOption } from '@/components/ui/combobox';
import { q } from '@/data/queries';
import type { Employee, Item, Vendor, WorkerType } from '@/data/types';
import { customerProjectOptions } from './time-logic';

/** Worker picker values: `employee:<id>` or `vendor:<id>`. */
export const workerValue = (type: WorkerType, id: string) => `${type}:${id}`;

export function parseWorker(value: string): { workerType: WorkerType; workerId: string } | null {
  const [type, id] = value.split(':');
  return (type === 'employee' || type === 'vendor') && id ? { workerType: type, workerId: id } : null;
}

/** Active employees first, then active vendors (contractors); `keep` keeps an inactive worker already chosen. */
export function workerOptions(employees: Employee[], vendors: Vendor[], keep = ''): ComboOption[] {
  return [
    ...employees
      .filter((e) => e.active || workerValue('employee', e.id) === keep)
      .map((e) => ({ value: workerValue('employee', e.id), label: e.displayName, sub: 'Employee' })),
    ...vendors
      .filter((v) => v.active || workerValue('vendor', v.id) === keep)
      .map((v) => ({ value: workerValue('vendor', v.id), label: v.displayName, sub: 'Vendor' })),
  ];
}

/** Service and non-inventory items that can be sold (the Service field on time). */
export const serviceItems = (items: Item[], keepId = ''): Item[] =>
  items.filter((i) => (i.active && i.sellable && i.type !== 'inventory') || i.id === keepId);

export function useTimeLookups() {
  const employees = useQuery(q.employees());
  const vendors = useQuery(q.allVendors());
  const customers = useQuery(q.customers());
  const projects = useQuery(q.projects());
  const items = useQuery(q.items());
  return useMemo(() => {
    const emp = employees.data ?? [];
    const ven = vendors.data ?? [];
    const cus = customers.data ?? [];
    const pro = projects.data ?? [];
    const itm = items.data ?? [];
    const workerName = (type: WorkerType, id: string) =>
      (type === 'employee' ? emp.find((e) => e.id === id) : ven.find((v) => v.id === id))?.displayName ?? '';
    const customerName = (id: string | null) => (id ? (cus.find((c) => c.id === id)?.displayName ?? '') : '');
    const projectName = (id: string | null) => (id ? (pro.find((p) => p.id === id)?.name ?? '') : '');
    const itemName = (id: string | null) => (id ? (itm.find((i) => i.id === id)?.name ?? '') : '');
    return {
      employees: emp,
      vendors: ven,
      customers: cus,
      projects: pro,
      items: itm,
      loading: employees.isPending || vendors.isPending || customers.isPending || projects.isPending,
      error: employees.error ?? vendors.error ?? customers.error ?? projects.error ?? null,
      workerName,
      customerName,
      projectName,
      itemName,
      /** "Customer : Project" or just the customer. */
      customerProjectName: (customerId: string | null, projectId: string | null) => {
        const c = customerName(customerId);
        const p = projectName(projectId);
        return p ? `${c} : ${p}` : c;
      },
      customerProjectOptions: (keepProjectId: string | null = null) =>
        customerProjectOptions(cus, pro, keepProjectId),
    };
  }, [
    employees.data,
    vendors.data,
    customers.data,
    projects.data,
    items.data,
    employees.isPending,
    vendors.isPending,
    customers.isPending,
    projects.isPending,
    employees.error,
    vendors.error,
    customers.error,
    projects.error,
  ]);
}

export type TimeLookups = ReturnType<typeof useTimeLookups>;
