/** Everyone with a login, the companies they are in, and the system administrator's changes to both. */
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { Loading, LoadError } from '@/components/ui/query-state';
import { listPeople, type Person, type PersonCompany } from '@/data/engine/system-people';
import { useSession } from '@/lib/auth/session';
import {
  ActivateDialog,
  AddDialog,
  DeactivateDialog,
  DefaultDialog,
  RemoveDialog,
  RoleDialog,
  type PersonAction,
} from './PersonDialog';
import {
  accessBlocked,
  defaultOptions,
  filterPeople,
  isSelf,
  personCompanyName,
  personName,
  removeBlocked,
  roleBlocked,
} from './people-logic';
import { PAGE_SIZE } from './system-logic';

interface Unfinished {
  personId: number;
  company: PersonCompany;
  /** When the list on screen at that moment was read: only a later one says anything about access. */
  listAt: number;
}

export function PeopleSection() {
  const people = useQuery({
    queryKey: ['system', 'people'],
    queryFn: listPeople,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  return (
    <section aria-labelledby="system-people-h" className="space-y-2">
      <h2 id="system-people-h" className="text-lg font-semibold">
        People
      </h2>
      {people.isPending ? (
        <Loading />
      ) : people.isError && !people.data ? (
        <LoadError error={people.error} onRetry={() => void people.refetch()} />
      ) : (
        <PeopleList
          people={people.data}
          readAt={people.dataUpdatedAt}
          stale={people.isError}
          onReload={() => people.refetch()}
        />
      )}
    </section>
  );
}

function PeopleList({
  people,
  readAt,
  stale,
  onReload,
}: {
  people: Person[];
  readAt: number;
  /** The last reload failed, so the list may be out of date. */
  stale: boolean;
  onReload: () => Promise<{ isSuccess: boolean }>;
}) {
  const session = useSession();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [action, setAction] = useState<PersonAction | null>(null);
  const [unfinished, setUnfinished] = useState<Unfinished[]>([]);
  /** What happened, once the dialog that would have said it is gone. */
  const [notice, setNotice] = useState<string | null>(null);
  // Focus goes back to the button that opened the dialog, or to the search box if it is gone.
  const opener = useRef<HTMLElement | null>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  // The person of the open dialog, kept for a message after they have left the list.
  const [opened, setOpened] = useState<Person | null>(null);
  const open = (next: PersonAction) => {
    setOpened(people.find((p) => p.id === next.personId) ?? null);
    opener.current = document.activeElement as HTMLElement | null;
    setNotice(null);
    setAction(next);
  };
  const close = () => setAction(null);
  // Only once the dialog is gone: while it is up, it pulls focus back in. The timer runs after the
  // dialog's own focus handling.
  useEffect(() => {
    if (action) return;
    const timer = setTimeout(() => {
      const from = opener.current;
      if (!from) return;
      opener.current = null;
      (from.isConnected && !from.matches(':disabled') ? from : searchBox.current)?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, [action]);

  const shown = filterPeople(people, search);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const slice = shown.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  const person = action ? people.find((p) => p.id === action.personId) : undefined;
  const sameRemoval = (u: Unfinished) =>
    action?.kind === 'remove' && u.personId === action.personId && u.company.id === action.company.id;
  const forget = (personId: number, companyId: number) =>
    setUnfinished((list) => list.filter((u) => u.personId !== personId || u.company.id !== companyId));
  // Access was given back: finishing the old removal now would take it away again.
  const restored = unfinished.find(
    (u) =>
      readAt > u.listAt &&
      people.some((p) => p.id === u.personId && p.companies.some((c) => c.id === u.company.id)),
  );
  if (restored) forget(restored.personId, restored.company.id);
  // A reload no longer has the person of the open dialog.
  if (action && !person) {
    const name = opened ? personName(opened) : 'That person';
    setAction(null);
    setNotice(`${name} no longer has a login. The list has been reloaded.`);
  }

  return (
    <>
      <div className="max-w-xs">
        <Label htmlFor="system-people-search">Search by name or email</Label>
        <Input
          ref={searchBox}
          id="system-people-search"
          type="search"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(0);
          }}
        />
      </div>
      {stale ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-warning-soft px-3 py-2 text-sm"
        >
          <span className="flex-1">The list of people couldn’t be reloaded and may be out of date.</span>
          <Button
            size="sm"
            onClick={() =>
              // This button leaves with the message.
              void onReload().then((r) => (r.isSuccess ? searchBox.current?.focus() : undefined))
            }
          >
            Retry
          </Button>
        </div>
      ) : null}
      <div aria-live="polite">
        {notice ? (
          <p className="rounded-md border border-border bg-warning-soft px-3 py-2 text-sm">{notice}</p>
        ) : null}
      </div>
      {unfinished.map((u) => {
        const who = people.find((p) => p.id === u.personId);
        return who ? (
          <div
            key={`${u.personId}-${u.company.id}`}
            role="status"
            className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-warning-soft px-3 py-2 text-sm"
          >
            <span className="flex-1">
              Removing {personName(who)} from {personCompanyName(u.company)} isn’t finished. Their access has
              ended.
            </span>
            <Button size="sm" onClick={() => open({ kind: 'remove', ...u })}>
              Finish removing
            </Button>
          </div>
        ) : null;
      })}
      <ul className="divide-y divide-border rounded-md border border-border bg-surface" aria-label="People">
        {slice.map((p) => (
          <PersonRow key={p.id} person={p} self={isSelf(p, session?.email)} onAction={open} />
        ))}
      </ul>
      {shown.length === 0 ? (
        <p className="text-sm text-muted">
          {people.length ? 'Nobody matches that search.' : 'Nobody has a login yet.'}
        </p>
      ) : null}
      {pages > 1 ? (
        <nav aria-label="People pages" className="flex items-center gap-3 text-sm">
          <Button size="sm" disabled={current === 0} onClick={() => setPage(current - 1)}>
            Previous
          </Button>
          <span aria-live="polite">
            Page {current + 1} of {pages}
          </span>
          <Button size="sm" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>
            Next
          </Button>
        </nav>
      ) : null}
      {action && person ? (
        action.kind === 'add' ? (
          <AddDialog
            person={person}
            people={people}
            companyId={action.companyId}
            onClose={close}
            onAdded={(companyId) => forget(person.id, companyId)}
          />
        ) : action.kind === 'role' ? (
          <RoleDialog person={person} people={people} company={action.company} onClose={close} />
        ) : action.kind === 'remove' ? (
          <RemoveDialog
            person={person}
            people={people}
            company={action.company}
            onClose={close}
            unfinished={unfinished.some(sameRemoval)}
            onUnfinished={() =>
              setUnfinished((list) => [
                ...list.filter((u) => !sameRemoval(u)),
                { personId: action.personId, company: action.company, listAt: readAt },
              ])
            }
            onDone={() => forget(action.personId, action.company.id)}
            onAlreadyGone={() =>
              setNotice(
                `${personName(person)} was already not a member of ${personCompanyName(action.company)}. There was nothing to remove.`,
              )
            }
          />
        ) : action.kind === 'deactivate' ? (
          <DeactivateDialog person={person} people={people} onClose={close} />
        ) : action.kind === 'activate' ? (
          <ActivateDialog person={person} people={people} onClose={close} />
        ) : (
          <DefaultDialog person={person} people={people} onClose={close} />
        )
      ) : null}
    </>
  );
}

const MEMBER_NOTE = {
  active: null,
  inactive: 'Access turned off',
  unknown: 'Can’t be checked now',
} as const;

const STATE_NOTE: Partial<Record<PersonCompany['state'], string>> = {
  suspended: 'Company suspended',
  inactive: 'Company inactive',
  deleting: 'Company being deleted',
  building: 'Company being set up',
  not_set_up: 'Company not set up',
};

/** A button that can't work is disabled and says why underneath. */
function PersonRow({
  person: p,
  self,
  onAction,
}: {
  person: Person;
  self: boolean;
  onAction: (a: PersonAction) => void;
}) {
  const name = personName(p);
  const fallback = p.companies.find((c) => c.id === p.defaultCompanyId);
  // Nothing to choose from and nothing to clear.
  const defaultOff = !fallback && defaultOptions(p).length === 0;
  return (
    <li className="px-4 py-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-2 font-semibold">
            <span className="break-words">{name}</span>
            {self ? <Badge tone="primary">You</Badge> : null}
            {p.active ? null : <Badge tone="danger">Login deactivated</Badge>}
            {p.emailConfirmed ? null : <Badge tone="warning">Email not confirmed</Badge>}
          </h3>
          <p className="break-all text-muted">{p.email}</p>
          <p className="text-muted">Default company: {fallback ? personCompanyName(fallback) : 'none'}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={!p.active}
            title={p.active ? undefined : 'Activate the login first.'}
            aria-label={`Add ${name} to a company`}
            onClick={() => onAction({ kind: 'add', personId: p.id })}
          >
            Add to company
          </Button>
          <Button
            size="sm"
            disabled={defaultOff}
            title={defaultOff ? 'They have no company that can be opened.' : undefined}
            aria-label={`Set the default company of ${name}`}
            onClick={() => onAction({ kind: 'default', personId: p.id })}
          >
            Default company
          </Button>
          {p.active ? (
            <Button
              size="sm"
              disabled={self}
              title={self ? 'You can’t deactivate your own login.' : undefined}
              aria-label={`Deactivate the login of ${name}`}
              onClick={() => onAction({ kind: 'deactivate', personId: p.id })}
            >
              Deactivate login
            </Button>
          ) : (
            <Button
              size="sm"
              aria-label={`Activate the login of ${name}`}
              onClick={() => onAction({ kind: 'activate', personId: p.id })}
            >
              Activate login
            </Button>
          )}
        </div>
      </div>
      {p.companies.length === 0 ? (
        <p className="mt-2 text-muted">In no company.</p>
      ) : (
        <ul className="mt-2 space-y-2" aria-label={`Companies of ${name}`}>
          {p.companies.map((c) => (
            <CompanyLine key={c.id} person={p} company={c} self={self} onAction={onAction} />
          ))}
        </ul>
      )}
    </li>
  );
}

function CompanyLine({
  person: p,
  company: c,
  self,
  onAction,
}: {
  person: Person;
  company: PersonCompany;
  self: boolean;
  onAction: (a: PersonAction) => void;
}) {
  const where = personCompanyName(c);
  const who = `${personName(p)} in ${where}`;
  const noRole = roleBlocked(p, c, self);
  const noRemove = removeBlocked(c, self);
  const noAccess = c.memberState === 'inactive' ? accessBlocked(p, c) : null;
  const why = [...new Set([noAccess, noRole, noRemove].filter(Boolean))];
  const notes = [MEMBER_NOTE[c.memberState], STATE_NOTE[c.state]].filter(Boolean);
  return (
    <li className="rounded-md bg-surface-2 px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 break-words">
          <span className="font-medium">{where}</span>
          {c.role ? `: ${c.role.name}` : ''}
          {c.isOwner ? ' (owner)' : ''}
          {notes.length ? <span className="block text-xs text-muted">{notes.join(' · ')}</span> : null}
        </p>
        <div className="flex flex-wrap gap-2">
          {c.memberState === 'inactive' ? (
            <Button
              size="sm"
              disabled={noAccess !== null}
              aria-label={`Give access back to ${who}`}
              onClick={() => onAction({ kind: 'add', personId: p.id, companyId: c.id })}
            >
              Give access back
            </Button>
          ) : null}
          <Button
            size="sm"
            disabled={noRole !== null}
            aria-label={`Change the role of ${who}`}
            onClick={() => onAction({ kind: 'role', personId: p.id, company: c })}
          >
            Change role
          </Button>
          <Button
            size="sm"
            disabled={noRemove !== null}
            aria-label={`Remove ${personName(p)} from ${where}`}
            onClick={() => onAction({ kind: 'remove', personId: p.id, company: c })}
          >
            Remove
          </Button>
        </div>
      </div>
      {why.length ? <p className="mt-1 text-xs text-muted">{why.join(' ')}</p> : null}
    </li>
  );
}
