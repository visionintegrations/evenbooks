import { useAppName } from '@/lib/app-name';

/** The program's display name, for use inside text: `Sign in to <AppName />`. */
export function AppName() {
  return <>{useAppName()}</>;
}
