// MOCK DATA. Invented customers for the Customers list and the invoice form.
import type { Terms } from '@/lib/dates';

export interface Customer {
  id: string;
  displayName: string;
  company?: string;
  email?: string;
  phone?: string;
  billingAddress: string;
  terms: Terms;
  customerType?: string;
  /** Integer cents. */
  openBalance: number;
  overdueBalance: number;
  estimates: number;
  unbilled: number;
  recentlyPaid: number;
  active: boolean;
  currency: string;
}

const c = (p: Partial<Customer> & Pick<Customer, 'id' | 'displayName'>): Customer => ({
  billingAddress: '',
  terms: 'net_30',
  openBalance: 0,
  overdueBalance: 0,
  estimates: 0,
  unbilled: 0,
  recentlyPaid: 0,
  active: true,
  currency: 'USD',
  ...p,
});

export const CUSTOMERS: Customer[] = [
  c({
    id: 'c01',
    displayName: 'Avery Chen',
    company: 'Chen Family Reunion',
    email: 'avery.chen@example.com',
    phone: '(555) 201-4410',
    billingAddress: '18 Orchard Way\nSpringfield, IL 62704',
    openBalance: 184_250,
    overdueBalance: 0,
    customerType: 'Private event',
    terms: 'net_15',
  }),
  c({
    id: 'c02',
    displayName: 'Lakeside Community Center',
    company: 'Lakeside Community Center',
    email: 'events@lakeside.example.org',
    phone: '(555) 310-0098',
    billingAddress: '400 Shore Rd\nLakeview, WI 53094',
    openBalance: 612_000,
    overdueBalance: 245_000,
    customerType: 'Nonprofit',
    estimates: 1,
  }),
  c({
    id: 'c03',
    displayName: 'Cedar Hall Venue',
    company: 'Cedar Hall Venue LLC',
    email: 'bookings@cedarhall.example.com',
    phone: '(555) 772-1934',
    billingAddress: '2 Cedar Hall Ln\nMaple Grove, MN 55311',
    openBalance: 1_048_075,
    overdueBalance: 0,
    customerType: 'Venue',
    unbilled: 1,
  }),
  c({
    id: 'c04',
    displayName: 'Jordan Patel',
    company: 'Patel Photography',
    email: 'jordan@patelphoto.example.com',
    phone: '(555) 640-2281',
    billingAddress: '77 Lens St, Apt 4\nRiverton, OR 97401',
    openBalance: 0,
    recentlyPaid: 1,
    customerType: 'Vendor partner',
  }),
  c({
    id: 'c05',
    displayName: 'Hillcrest School PTA',
    company: 'Hillcrest Elementary PTA',
    email: 'pta@hillcrest.example.org',
    phone: '(555) 118-5520',
    billingAddress: '900 School Rd\nHillcrest, OH 43004',
    openBalance: 96_000,
    overdueBalance: 96_000,
    customerType: 'Nonprofit',
    terms: 'due_on_receipt',
  }),
  c({
    id: 'c06',
    displayName: 'Morgan & Reyes Wedding',
    company: undefined,
    email: 'sam.reyes@example.com',
    phone: '(555) 903-4471',
    billingAddress: '5 Willow Ct\nFairview, TX 75069',
    openBalance: 375_000,
    customerType: 'Private event',
    estimates: 1,
  }),
  c({
    id: 'c07',
    displayName: 'Summit Tech Offsite',
    company: 'Summit Tech Group',
    email: 'ap@summittech.example.com',
    phone: '(555) 450-7720',
    billingAddress: '1200 Ridge Pkwy, Suite 300\nBoulder, CO 80301',
    openBalance: 1_520_000,
    overdueBalance: 380_000,
    customerType: 'Corporate',
    terms: 'net_60',
  }),
  c({
    id: 'c08',
    displayName: 'Green Street Fair',
    company: 'Green Street Merchants Assn.',
    email: 'fair@greenstreet.example.org',
    phone: '(555) 233-9087',
    billingAddress: '1 Green St\nOakdale, CA 95361',
    openBalance: 0,
    customerType: 'Nonprofit',
    recentlyPaid: 1,
  }),
  c({
    id: 'c09',
    displayName: 'Priya Natarajan',
    email: 'priya.n@example.com',
    phone: '(555) 671-0043',
    billingAddress: '33 Birch Ave\nEastport, ME 04631',
    openBalance: 42_500,
    customerType: 'Private event',
    terms: 'due_on_receipt',
  }),
  c({
    id: 'c10',
    displayName: 'Harborview Rotary Club',
    company: 'Harborview Rotary',
    email: 'treasurer@harborview.example.org',
    phone: '(555) 820-6610',
    billingAddress: 'PO Box 210\nHarborview, WA 98335',
    openBalance: 218_840,
    overdueBalance: 0,
    customerType: 'Nonprofit',
  }),
  c({
    id: 'c11',
    displayName: 'Oak & Ivy Catering',
    company: 'Oak & Ivy Catering Inc.',
    email: 'office@oakivy.example.com',
    phone: '(555) 349-1180',
    billingAddress: '88 Market St\nCenterville, PA 19001',
    openBalance: 0,
    customerType: 'Vendor partner',
    active: false,
  }),
  c({
    id: 'c12',
    displayName: 'Riverbend Marathon',
    company: 'Riverbend Running Club',
    email: 'race@riverbend.example.org',
    phone: '(555) 562-7734',
    billingAddress: '410 River Rd\nRiverbend, NC 27526',
    openBalance: 890_000,
    overdueBalance: 890_000,
    customerType: 'Nonprofit',
  }),
  c({
    id: 'c13',
    displayName: 'Taylor Brooks',
    email: 'taylor.brooks@example.com',
    phone: '(555) 718-2205',
    billingAddress: '9 Elm St\nGlenwood, IA 51534',
    openBalance: 0,
    customerType: 'Private event',
  }),
  c({
    id: 'c14',
    displayName: 'Westgate Business Park',
    company: 'Westgate Property Mgmt',
    email: 'pm@westgate.example.com',
    phone: '(555) 991-3302',
    billingAddress: '3000 Westgate Blvd\nPlainview, NE 68769',
    openBalance: 264_300,
    customerType: 'Corporate',
    unbilled: 1,
  }),
];

export interface Product {
  id: string;
  name: string;
  sku: string;
  description: string;
  /** Integer cents. */
  rate: number;
  taxable: boolean;
}

export const PRODUCTS: Product[] = [
  {
    id: 'p1',
    name: 'Tent rental 20x30',
    sku: 'TNT-2030',
    description: 'Frame tent 20 ft x 30 ft, one day, installed',
    rate: 85_000,
    taxable: true,
  },
  {
    id: 'p2',
    name: 'Folding chair rental',
    sku: 'CHR-FLD',
    description: 'White folding chair, per chair per day',
    rate: 325,
    taxable: true,
  },
  {
    id: 'p3',
    name: 'Round table rental',
    sku: 'TBL-60R',
    description: '60 in round table seats 8, per day',
    rate: 1_400,
    taxable: true,
  },
  {
    id: 'p4',
    name: 'Lighting package',
    sku: 'LGT-STD',
    description: 'String lights and uplights, set up and strike',
    rate: 42_500,
    taxable: true,
  },
  {
    id: 'p5',
    name: 'Event setup labor',
    sku: 'LBR-HR',
    description: 'Setup and teardown crew, per crew hour',
    rate: 6_500,
    taxable: false,
  },
  {
    id: 'p6',
    name: 'Delivery and pickup',
    sku: 'DLV',
    description: 'Round-trip delivery within 25 miles',
    rate: 15_000,
    taxable: false,
  },
];

export const TAX_RATES = [
  { id: 'none', label: 'No sales tax', rate: 0 },
  { id: 'county', label: 'County rate (7.25%)', rate: 7.25 },
  { id: 'city', label: 'City + county (8.5%)', rate: 8.5 },
];
