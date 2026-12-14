import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useCan } from '@/lib/permissions';
import { scheduleAbilities } from './logic';
import { rsq } from './queries';

/**
 * "Schedule email" for a report the engine can send on a repeat. A custom report opens the form on that
 * report; a standard report carries its on-screen options and is saved as a custom report with the schedule.
 * Hidden for roles without the schedule ability and for report types that can't be scheduled.
 */
export function ScheduleEmailButton({
  reportKey,
  savedId,
  options,
  variant = 'secondary',
  size,
  label = 'Schedule email',
}: {
  reportKey: string;
  savedId?: string;
  options?: Record<string, unknown>;
  variant?: 'secondary' | 'link' | 'ghost';
  size?: 'sm';
  label?: string;
}) {
  const abilities = scheduleAbilities(useCan());
  const settings = useQuery({ ...rsq.settings(), enabled: abilities.use });
  const navigate = useNavigate();
  if (!abilities.use || !settings.data?.schedulableReportTypes.includes(reportKey)) return null;
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      onClick={() =>
        void navigate({
          to: '/reports/schedules/new',
          search: savedId
            ? { saved: savedId }
            : { report: reportKey, opts: options ? JSON.stringify(options) : undefined },
        })
      }
    >
      {variant === 'secondary' ? <Mail className="size-4" /> : null} {label}
    </Button>
  );
}
