import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockSource, resetMockState } from '@/mocks/api';
import { billMockCharges } from '@/mocks/billable';
import { renderRoute } from '@/test/render-route';
import { SettingsEditProvider } from '@/features/settings/SettingsSection';
import { MileagePage } from './MileagePage';
import { MileageDeductionReportPage } from './MileageDeductionReportPage';
import { MileageSettingsSections } from './MileageSettingsSections';

const role = (...pairs: [string, string][]) => pairs.map(([subject, action]) => ({ subject, action }));

describe('mileage screens (sample data)', () => {
  beforeEach(() => resetMockState());
  afterEach(() => vi.restoreAllMocks());

  it('lists trips newest first with exact deductions and a hint where no rate applies', async () => {
    renderRoute(MileagePage, { routePath: '/mileage' });
    const table = await screen.findByRole('table', { name: 'Trips' });
    const venue = await within(table).findByRole('row', { name: /Venue walk-through/ });
    expect(venue).toHaveTextContent('Delivery van');
    expect(venue).toHaveTextContent('120.00');
    expect(venue).toHaveTextContent('Lakeside Community Center');
    expect(venue).toHaveTextContent('Billable');
    // 120 × 0.725 = 87.00
    expect(venue).toHaveTextContent('87.00');
    // 35.5 × 0.725 = 25.7375 → 25.74; 18.25 × 0.70 = 12.775 → 12.78
    expect(within(table).getByRole('row', { name: /Supplier pickup/ })).toHaveTextContent('25.74');
    expect(within(table).getByRole('row', { name: /Bank deposit/ })).toHaveTextContent('12.78');
    const show = within(table).getByRole('row', { name: /Trade show/ });
    expect(show).toHaveTextContent('No rate');
    expect(within(show).getByTitle(/No mileage rate covers this date/)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/no deduction yet/);
    expect(within(table).getByRole('row', { name: /Weekend errand/ })).not.toHaveTextContent('No rate');
  });

  it('shows a billable trip waiting for an invoice with its billed amount (M7-3d-c)', async () => {
    renderRoute(MileagePage, { routePath: '/mileage' });
    const table = await screen.findByRole('table', { name: 'Trips' });
    // 120 mi at the sample billable rate 0.80 = 96.00, waiting for an invoice.
    expect(await within(table).findByRole('row', { name: /Venue walk-through/ })).toHaveTextContent(
      'Not yet billed · 96.00',
    );
  });

  it('a billed trip locks its billing fields and cannot be deleted (M7-3d-c)', async () => {
    billMockCharges([{ id: 'bc-t1' }], 'c02', 'inv-sample-9');
    renderRoute(MileagePage, { routePath: '/mileage' });
    const table = await screen.findByRole('table', { name: 'Trips' });
    const venue = await within(table).findByRole('row', { name: /Venue walk-through/ });
    await waitFor(() => expect(venue).toHaveTextContent('Billed'));
    expect(within(venue).queryByRole('button', { name: /Delete trip/ })).toBeNull();
    await userEvent.click(within(venue).getByRole('button', { name: /Edit trip/ }));
    const form = await screen.findByRole('form', { name: 'Trip' });
    expect(within(form).getByRole('note')).toHaveTextContent(/on an invoice/);
    expect(within(form).getByLabelText('Miles *')).toBeDisabled();
    expect(within(form).getByLabelText('Trip date *')).toBeDisabled();
    expect(within(form).getByRole('checkbox', { name: 'Billable' })).toBeDisabled();
    expect(within(form).getByLabelText('Purpose')).toBeEnabled();
    // The sample source refuses a locked change the way the engine does.
    const trip = await mockSource.trip('tr1');
    await expect(mockSource.saveTrip('tr1', { ...trip, miles: 13000 } as never)).rejects.toMatchObject({
      codes: ['TRIP_BILLED'],
    });
    await expect(mockSource.deleteTrip('tr1')).rejects.toMatchObject({ codes: ['TRIP_BILLED'] });
  });

  it('sorts and filters the whole trips list from the column headers', async () => {
    renderRoute(MileagePage, { routePath: '/mileage' });
    const table = await screen.findByRole('table', { name: 'Trips' });
    const bodyRows = () => within(table.querySelector('tbody')!).queryAllByRole('row');
    await userEvent.type(within(table).getByLabelText('Filter Purpose'), 'venue');
    await waitFor(() => expect(bodyRows()).toHaveLength(1));
    expect(bodyRows()[0]).toHaveTextContent('Venue walk-through');
    expect(screen.getByText('1 rows match')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await userEvent.click(within(table).getByRole('button', { name: 'Miles' }));
    await waitFor(() => {
      const miles = bodyRows().map((r) =>
        Number(r.querySelectorAll('td')[3]!.textContent!.replace(/,/g, '')),
      );
      expect(miles.length).toBeGreaterThan(1);
      expect(miles).toEqual([...miles].sort((a, b) => b - a));
    });
  });

  it('filters by purpose type', async () => {
    renderRoute(MileagePage, { routePath: '/mileage' });
    const table = await screen.findByRole('table', { name: 'Trips' });
    await within(table).findByText('Weekend errand');
    await userEvent.selectOptions(screen.getByLabelText('Purpose type'), 'personal');
    await waitFor(() => expect(within(table).queryByText('Venue walk-through')).toBeNull());
    expect(
      within(screen.getByRole('table', { name: 'Trips' })).getByText('Weekend errand'),
    ).toBeInTheDocument();
  });

  it('names a choice filter by its label for the printed page', async () => {
    renderRoute(MileagePage, { routePath: '/mileage' });
    const table = await screen.findByRole('table', { name: 'Trips' });
    await userEvent.selectOptions(within(table).getByLabelText('Filter Billing'), 'no_rate');
    expect(await screen.findByText('Filtered by Billing is No billable rate.')).toBeInTheDocument();
  });

  it('adds a trip: checks fields, shows Billable only once a customer is chosen', async () => {
    const save = vi.spyOn(mockSource, 'saveTrip');
    renderRoute(MileagePage, { routePath: '/mileage' });
    await userEvent.click(await screen.findByRole('button', { name: 'Add trip' }));
    const form = await screen.findByRole('form', { name: 'Trip' });
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(within(form).getByText('Choose a vehicle.')).toBeInTheDocument();
    expect(within(form).getByText('Enter the miles driven.')).toBeInTheDocument();
    expect(within(form).queryByRole('checkbox', { name: 'Billable' })).toBeNull();

    await userEvent.selectOptions(within(form).getByLabelText('Vehicle *'), 'v1');
    await userEvent.type(within(form).getByLabelText('Miles *'), '12.345');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(within(form).getByText(/up to 2 decimal places/)).toBeInTheDocument();
    await userEvent.clear(within(form).getByLabelText('Miles *'));
    await userEvent.type(within(form).getByLabelText('Miles *'), '42.25');
    await userEvent.type(within(form).getByLabelText('Purpose'), 'Client lunch');
    await userEvent.click(within(form).getByRole('combobox', { name: 'Customer' }));
    await userEvent.click(await screen.findByRole('option', { name: /^Avery Chen/ }));
    const billable = within(form).getByRole('checkbox', { name: 'Billable' });
    await userEvent.click(billable);
    // Switching to personal hides the customer and Billable, and neither is sent.
    await userEvent.click(within(form).getByRole('radio', { name: 'Personal' }));
    expect(within(form).queryByRole('checkbox', { name: 'Billable' })).toBeNull();
    await userEvent.click(within(form).getByRole('radio', { name: 'Business' }));
    expect(within(form).getByRole('checkbox', { name: 'Billable' })).toBeChecked();
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0]![1]).toMatchObject({
      vehicleId: 'v1',
      miles: 4225,
      purposeType: 'business',
      customerId: 'c01',
      billable: true,
    });
    const table = screen.getByRole('table', { name: 'Trips' });
    expect(await within(table).findByRole('row', { name: /Client lunch/ })).toHaveTextContent('42.25');
  });

  it('edits and deletes a trip', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderRoute(MileagePage, { routePath: '/mileage' });
    const table = await screen.findByRole('table', { name: 'Trips' });
    const row = await within(table).findByRole('row', { name: /Supplier pickup/ });
    await userEvent.click(within(row).getByRole('button', { name: /^Edit trip/ }));
    const form = await screen.findByRole('form', { name: 'Trip' });
    expect(within(form).getByLabelText('Miles *')).toHaveValue('35.5');
    await userEvent.clear(within(form).getByLabelText('Miles *'));
    await userEvent.type(within(form).getByLabelText('Miles *'), '40');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    // 40 × 0.725 = 29.00
    await waitFor(() =>
      expect(
        within(screen.getByRole('table', { name: 'Trips' })).getByRole('row', { name: /Supplier pickup/ }),
      ).toHaveTextContent('29.00'),
    );
    const again = within(screen.getByRole('table', { name: 'Trips' })).getByRole('row', {
      name: /Supplier pickup/,
    });
    await userEvent.click(within(again).getByRole('button', { name: /^Delete trip/ }));
    await waitFor(() => expect(screen.queryByText('Supplier pickup')).toBeNull());
  });

  it('hides write actions without Mileage Manage', async () => {
    vi.spyOn(mockSource, 'abilities').mockResolvedValue(role(['Mileage', 'View']));
    renderRoute(MileagePage, { routePath: '/mileage' });
    const table = await screen.findByRole('table', { name: 'Trips' });
    await within(table).findByText('Venue walk-through');
    expect(screen.queryByRole('button', { name: 'Add trip' })).toBeNull();
    expect(within(table).queryByRole('button', { name: /^Edit trip/ })).toBeNull();
  });

  it('vehicles: delete in use explains to make it inactive; make inactive works', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderRoute(MileagePage, { routePath: '/mileage', url: '/mileage?tab=vehicles' });
    const table = await screen.findByRole('table', { name: 'Vehicles' });
    const van = await within(table).findByRole('row', { name: /Delivery van/ });
    await userEvent.click(within(van).getByRole('button', { name: 'Delete Delivery van' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This vehicle has trips logged, so it can’t be deleted. Make it inactive to hide it instead.',
    );
    await userEvent.click(within(van).getByRole('button', { name: 'Make inactive' }));
    await waitFor(async () =>
      expect((await mockSource.vehicles()).find((v) => v.id === 'v1')?.active).toBe(false),
    );
    expect(
      await within(screen.getByRole('table', { name: 'Vehicles' })).findByRole('row', {
        name: /Delivery van/,
      }),
    ).toHaveTextContent('Inactive');
  });

  it('vehicles: adds one and checks the name', async () => {
    renderRoute(MileagePage, { routePath: '/mileage', url: '/mileage?tab=vehicles' });
    await userEvent.click(await screen.findByRole('button', { name: 'Add vehicle' }));
    const form = await screen.findByRole('form', { name: 'Vehicle' });
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(within(form).getByText('Enter a name for the vehicle.')).toBeInTheDocument();
    await userEvent.type(within(form).getByLabelText('Name *'), 'Box truck');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(
      await within(await screen.findByRole('table', { name: 'Vehicles' })).findByText('Box truck'),
    ).toBeInTheDocument();
  });

  it('settings: edits the rate table exactly and the billable rate', async () => {
    const saveRate = vi.spyOn(mockSource, 'saveMileageRate');
    renderRoute(
      () => (
        <SettingsEditProvider>
          <MileageSettingsSections />
        </SettingsEditProvider>
      ),
      { routePath: '/settings' },
    );
    const table = await screen.findByRole('table', { name: 'Mileage rates' });
    expect(table).toHaveTextContent('0.725');
    expect(table).toHaveTextContent('0.70');
    await userEvent.click(screen.getByRole('button', { name: 'Edit Mileage rates' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add rate' }));
    await userEvent.type(screen.getByLabelText('Effective from, row 3'), '2027-01-01');
    await userEvent.type(screen.getByLabelText('Rate per mile, row 3'), '0.73055');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      (await screen.findAllByText('Enter a rate above 0, with up to 4 decimal places.')).length,
    ).toBeGreaterThan(0);
    await userEvent.clear(screen.getByLabelText('Rate per mile, row 3'));
    await userEvent.type(screen.getByLabelText('Rate per mile, row 3'), '0.7305');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(saveRate).toHaveBeenCalledWith(null, { effectiveFrom: '2027-01-01', ratePerMile: 7305 }),
    );
    expect(await screen.findByRole('table', { name: 'Mileage rates' })).toHaveTextContent('0.7305');

    await userEvent.click(screen.getByRole('button', { name: 'Edit Billable mileage' }));
    const rate = screen.getByLabelText('Billable rate per mile');
    expect(rate).toHaveValue('0.80');
    await userEvent.clear(rate);
    await userEvent.type(rate, '0.8125');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await mockSource.mileageSettings()).billableRatePerMile).toBe(8125));
  });

  it('settings: no edit pencils without the abilities', async () => {
    vi.spyOn(mockSource, 'abilities').mockResolvedValue(role(['Mileage', 'View']));
    renderRoute(
      () => (
        <SettingsEditProvider>
          <MileageSettingsSections />
        </SettingsEditProvider>
      ),
      { routePath: '/settings' },
    );
    await screen.findByRole('table', { name: 'Mileage rates' });
    expect(screen.queryByRole('button', { name: 'Edit Mileage rates' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit Billable mileage' })).toBeNull();
  });

  it('report: per-vehicle rows and totals; missing rates list the dates', async () => {
    renderRoute(MileageDeductionReportPage, { routePath: '/reports/mileage-deduction' });
    const from = await screen.findByLabelText('From');
    const to = screen.getByLabelText('To');
    await userEvent.clear(from);
    await userEvent.type(from, '2026-01-01');
    await userEvent.clear(to);
    await userEvent.type(to, '2026-12-31');
    const table = await screen.findByRole('table', { name: 'Mileage Deduction' });
    // Van: 87.00 + 25.74 = 112.74; car: 12.78; total 125.52
    expect(within(table).getByRole('row', { name: 'Total for Delivery van' })).toHaveTextContent('112.74');
    expect(within(table).getByRole('row', { name: 'Total for Owner’s car' })).toHaveTextContent('12.78');
    expect(screen.getByTestId('mileage-total-deduction')).toHaveTextContent('$125.52');
    expect(within(table).getByRole('row', { name: 'Total' })).toHaveTextContent('Business 173.75 mi');

    await userEvent.clear(from);
    await userEvent.type(from, '2024-01-01');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/No mileage rate covers some business trips/);
    expect(within(alert).getByRole('list', { name: 'Dates without a rate' })).toHaveTextContent('11/05/2024');
  });
});
