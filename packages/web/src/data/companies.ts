/**
 * The company list behind the top-bar switcher and Gear → Switch company (M8 P9b, G24). Signed-in sessions read
 * the user's companies from the engine; sample-data sessions keep the two sample companies.
 */
import { queryOptions } from '@tanstack/react-query';
import { mockApi } from '@/mocks/api';
import { listCompanies } from './engine/companies';
import { isSampleData } from './source';

export const companiesQ = {
  list: () =>
    queryOptions({
      queryKey: ['companies'],
      queryFn: () => (isSampleData() ? mockApi.organizations() : listCompanies()),
      staleTime: 60_000,
    }),
};
