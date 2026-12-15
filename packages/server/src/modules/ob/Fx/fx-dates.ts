import * as moment from 'moment';

/** A document or rate date as YYYY-MM-DD (today when missing). */
export const toIsoDate = (value: unknown): string | null => {
  if (value === undefined || value === null || value === '')
    return moment().format('YYYY-MM-DD');
  const m = moment(value as moment.MomentInput, moment.ISO_8601, true);
  const parsed = m.isValid() ? m : moment(String(value), 'YYYY-MM-DD', true);
  return parsed.isValid() ? parsed.format('YYYY-MM-DD') : null;
};
