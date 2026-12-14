import { Button } from '@/components/ui/button';
import { Input, Label, Select } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { formatValue } from './logic';
import type { CustomFieldValuesState } from './use-custom-field-values';

/**
 * Custom fields on a form header (after the standard header fields) or on a customer, vendor or product form
 * ("Additional info"). Renders nothing when no field applies.
 */
export function CustomFieldsBlock({
  state,
  title,
  className,
}: {
  state: CustomFieldValuesState;
  title?: string;
  className?: string;
}) {
  const { fields, edits, problems, setValue, failed, retry } = state;
  if (!fields.length) return null;
  return (
    <section aria-label={title ?? 'Custom fields'} className={cn('mt-4', className)}>
      {title ? <h3 className="mb-2 text-sm font-semibold">{title}</h3> : null}
      {failed ? (
        <div
          role="alert"
          className="mb-2 flex items-center gap-3 rounded-md border border-danger/40 bg-danger-soft p-2 text-sm"
        >
          <span className="flex-1">{failed.message}</span>
          <Button type="button" size="sm" onClick={() => void retry()}>
            Retry
          </Button>
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
        {fields.map((f) => {
          const id = `cf-${f.fieldId}`;
          const value = edits[f.fieldId] ?? f.value ?? '';
          const problem = problems[f.fieldId];
          if (f.readOnly) {
            return (
              <div key={f.fieldId}>
                <Label htmlFor={id}>{f.name}</Label>
                <p
                  id={id}
                  className="py-1.5 text-sm"
                  title="This field is no longer in use; its value is kept."
                >
                  {formatValue(f.dataType, f.value) || '-'}
                </p>
              </div>
            );
          }
          return (
            <div key={f.fieldId}>
              <Label htmlFor={id}>{f.name}</Label>
              {f.dataType === 'dropdown' ? (
                <Select id={id} value={value} onChange={(e) => setValue(f.fieldId, e.target.value)}>
                  <option value="">Choose…</option>
                  {f.options.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                  {value && !f.options.includes(value) ? <option value={value}>{value}</option> : null}
                </Select>
              ) : (
                <Input
                  id={id}
                  type={f.dataType === 'date' ? 'date' : 'text'}
                  inputMode={f.dataType === 'number' ? 'decimal' : undefined}
                  className={f.dataType === 'number' ? 'num' : undefined}
                  maxLength={f.dataType === 'text' ? 255 : undefined}
                  aria-invalid={Boolean(problem)}
                  value={value}
                  onChange={(e) => setValue(f.fieldId, e.target.value)}
                />
              )}
              {problem ? <p className="mt-1 text-xs text-danger">{problem}</p> : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
