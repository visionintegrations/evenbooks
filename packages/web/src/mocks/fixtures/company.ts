// MOCK DATA. Invented names; any resemblance to a real business is coincidental.

export interface Organization {
  id: string;
  name: string;
  baseCurrency: string;
  /** The company deactivated this person: listed, but it can't be opened. */
  accessDeactivated?: boolean;
  /** The user chose it to open after sign-in. */
  isDefault?: boolean;
}

export const ORGANIZATIONS: Organization[] = [
  { id: 'demo-org', name: 'Sample Events & Rentals Co.', baseCurrency: 'USD' },
  { id: 'demo-org-2', name: 'Sample Consulting LLC', baseCurrency: 'USD' },
];

export const CURRENT_USER = {
  firstName: 'Alex',
  lastName: 'Morgan',
  email: 'alex.morgan@example.com',
  role: 'Admin',
};

export interface Notification {
  id: string;
  kind: 'bank' | 'invoice' | 'email';
  text: string;
  when: string;
}

export const NOTIFICATIONS: Notification[] = [
  {
    id: 'n1',
    kind: 'bank',
    text: 'Business Credit Card: the bank asked us to sign in again.',
    when: '2h ago',
  },
  { id: 'n2', kind: 'invoice', text: '3 invoices became overdue this week.', when: 'Yesterday' },
  { id: 'n3', kind: 'email', text: 'Invoice 1038 to Lakeside Community Center bounced.', when: '2 days ago' },
];
