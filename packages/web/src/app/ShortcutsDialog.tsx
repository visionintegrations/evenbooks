import { useAppName } from '@/lib/app-name';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/misc';
import { SCOPE_LABELS, SHORTCUTS, type ShortcutScope } from '@/lib/shortcuts/registry';
import { useShell } from './shell-state';

/** Ctrl+Alt+? sheet listing every shortcut in the registry (spec 9). */
export function ShortcutsDialog() {
  const appName = useAppName();
  const { shortcutsOpen, setShortcutsOpen } = useShell();
  const scopes: ShortcutScope[] = ['global', 'form', 'date', 'grid'];
  return (
    <Dialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
      <DialogContent
        title="Keyboard shortcuts"
        description="Ctrl+Alt on Windows and Linux; Ctrl+Option on a Mac."
        className="w-[min(760px,94vw)]"
      >
        <div className="grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-2">
          {scopes.map((scope) => (
            <section key={scope}>
              <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-subtle">
                {SCOPE_LABELS[scope]}
              </h3>
              <table className="w-full text-sm">
                <tbody>
                  {SHORTCUTS.filter((s) => s.scope === scope).map((s) => (
                    <tr key={s.id} className="border-b border-border last:border-0">
                      <td className="py-1.5 pr-3">
                        {s.description}
                        {s.evenbooks ? <span className="ml-1 text-xs text-subtle">({appName})</span> : null}
                      </td>
                      <td className="whitespace-nowrap py-1.5 text-right">
                        <span className="inline-flex gap-0.5">
                          {s.keys.map((k, i) =>
                            k === '/' ? (
                              <span key={i} className="px-0.5 text-subtle">
                                /
                              </span>
                            ) : (
                              <Kbd key={i}>{k}</Kbd>
                            ),
                          )}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
