import { useReducer } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { ChevronLeft } from 'lucide-react';
import { Badge } from '@/components/ui/misc';
import { isQboResource, QboImportError } from '@/data/engine/qboImport';
import { ApiError } from '@/lib/api/errors';
import { useIsSampleData } from '@/data/use-sample-data';
import { abilityReason, stepFor, type UploadDraft } from './import-logic';
import { writeStatus } from './import-status';
import { fileErrorText, FILE_MESSAGES, PARTIAL_FAILURE } from './messages';
import { useCommit, useConversionDate, useDryRun } from './queries';
import { CheckStep } from './CheckStep';
import { ImportStepper, type WizardStage } from './ImportStepper';
import { SummaryStep } from './SummaryStep';
import { UploadStep } from './UploadStep';
import { useImportAbilities } from './use-import-abilities';
import type { ImportStep, QboCommitResult, QboPlan, QboResource } from './types';

export interface WizardState {
  stage: WizardStage;
  draft: UploadDraft;
  /** true once the user edited the conversion date (so the company default no longer fills it). */
  dateTouched: boolean;
  plan: QboPlan | null;
  skipInvalid: boolean;
  result: QboCommitResult | null;
  error: string | null;
  notice: string | null;
}

export type WizardAction =
  | { type: 'edit'; patch: Partial<UploadDraft> }
  | { type: 'checked'; plan: QboPlan }
  | { type: 'check-failed'; error: string }
  | { type: 'skip'; value: boolean }
  | { type: 'back' }
  | { type: 'committed'; result: QboCommitResult }
  | { type: 'rows-changed'; plan: QboPlan; notice: string }
  | { type: 'commit-failed'; error: string }
  | { type: 'again' };

export const initialWizard: WizardState = {
  stage: 'upload',
  draft: { file: null, conversionDate: '', source: '' },
  dateTouched: false,
  plan: null,
  skipInvalid: false,
  result: null,
  error: null,
  notice: null,
};

export function wizardReducer(state: WizardState, action: WizardAction): WizardState {
  switch (action.type) {
    case 'edit':
      return {
        ...state,
        draft: { ...state.draft, ...action.patch },
        dateTouched: state.dateTouched || 'conversionDate' in action.patch,
        error: null,
      };
    case 'checked':
      return { ...state, stage: 'check', plan: action.plan, skipInvalid: false, error: null, notice: null };
    case 'check-failed':
      return { ...state, stage: 'upload', error: action.error };
    case 'skip':
      return { ...state, skipInvalid: action.value };
    case 'back':
      return { ...state, stage: 'upload', error: null, notice: null };
    case 'committed':
      return { ...state, stage: 'summary', result: action.result, error: null, notice: null };
    case 'rows-changed':
      return {
        ...state,
        stage: 'check',
        plan: action.plan,
        skipInvalid: false,
        error: null,
        notice: action.notice,
      };
    case 'commit-failed':
      return { ...state, stage: 'check', error: action.error };
    case 'again':
      return { ...initialWizard, draft: state.draft, dateTouched: state.dateTouched };
  }
}

/** The fresh plan the engine sends with IMPORT_VALIDATION_FAILED, merged onto the checked one (columns kept). */
function changedPlan(err: unknown, previous: QboPlan): QboPlan | null {
  if (!(err instanceof QboImportError) || err.code !== 'IMPORT_VALIDATION_FAILED') return null;
  const p = err.payload as Partial<QboPlan> | null;
  if (!p || !Array.isArray(p.rows)) return null;
  return {
    ...previous,
    totalRows: p.totalRows ?? p.rows.length,
    validRows: p.validRows ?? 0,
    errorRows: p.errorRows ?? 0,
    rows: p.rows,
  };
}

/** A commit failure that isn't the engine refusing the request up front: some rows may be saved. */
function maybePartial(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true; // network error / timeout
  return err.status >= 500 || err.status === 408 || err.status === 504;
}

/** `/migration/$resource`: validates the data type, then runs the wizard. */
export function ImportWizardPage() {
  const params = useParams({ strict: false }) as { resource?: string };
  if (!isQboResource(params.resource)) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-10">
        <h1 className="text-2xl font-semibold tracking-tight">Import data</h1>
        <p className="mt-3 text-sm">{FILE_MESSAGES.IMPORT_RESOURCE_UNKNOWN}</p>
        <Link to="/migration" className="mt-3 inline-block text-sm text-primary hover:underline">
          Back to Import data
        </Link>
      </div>
    );
  }
  return <ImportWizard key={params.resource} resource={params.resource} />;
}

function ImportWizard({ resource }: { resource: QboResource }) {
  const step: ImportStep = stepFor(resource);
  const sample = useIsSampleData();
  const ability = useImportAbilities()[resource];
  const companyDate = useConversionDate();
  const [state, dispatch] = useReducer(wizardReducer, initialWizard);
  const dryRun = useDryRun(resource);
  const commit = useCommit(resource);

  const draft: UploadDraft = state.dateTouched
    ? state.draft
    : { ...state.draft, conversionDate: state.draft.conversionDate || companyDate || '' };
  const input = () => ({
    file: draft.file!,
    conversionDate: draft.conversionDate || undefined,
    source: draft.source.trim() || undefined,
  });

  const runCheck = () =>
    dryRun.mutate(input(), {
      onSuccess: (plan) => {
        writeStatus(resource, { state: 'checked' });
        dispatch({ type: 'checked', plan });
      },
      onError: (err) => dispatch({ type: 'check-failed', error: fileErrorText(err, step) }),
    });

  const runImport = () =>
    commit.mutate(
      { ...input(), skipInvalid: state.skipInvalid || undefined },
      {
        onSuccess: (result) => {
          writeStatus(resource, {
            state: 'imported',
            count: result.created + result.updated + result.matched,
          });
          dispatch({ type: 'committed', result });
        },
        onError: (err) => {
          const fresh = state.plan ? changedPlan(err, state.plan) : null;
          if (fresh) {
            dispatch({ type: 'rows-changed', plan: fresh, notice: FILE_MESSAGES.IMPORT_VALIDATION_FAILED });
            return;
          }
          const text = fileErrorText(err, step);
          dispatch({ type: 'commit-failed', error: maybePartial(err) ? `${text} ${PARTIAL_FAILURE}` : text });
        },
      },
    );

  const checkReason = abilityReason(step, ability, 'check');

  return (
    <div className="mx-auto max-w-[1200px] px-6 py-5">
      <Link to="/migration" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
        <ChevronLeft className="size-4" aria-hidden />
        Import data
      </Link>
      <h1 className="mt-1 flex items-center gap-2 text-2xl font-semibold tracking-tight">
        Import {step.title.toLowerCase()} {sample ? <Badge tone="warning">Sample data</Badge> : null}
      </h1>
      <div className="mt-3">
        <ImportStepper stage={state.stage} />
      </div>

      <div className="mt-5">
        {checkReason ? (
          <p className="text-sm">{checkReason}</p>
        ) : state.stage === 'upload' || !state.plan ? (
          <UploadStep
            step={step}
            draft={draft}
            onChange={(patch) => dispatch({ type: 'edit', patch })}
            onSubmit={runCheck}
            pending={dryRun.isPending}
            error={state.error}
          />
        ) : state.stage === 'check' || !state.result ? (
          <CheckStep
            step={step}
            plan={state.plan}
            skipInvalid={state.skipInvalid}
            onSkipChange={(value) => dispatch({ type: 'skip', value })}
            onBack={() => dispatch({ type: 'back' })}
            onImport={runImport}
            pending={commit.isPending}
            importBlockedReason={abilityReason(step, ability, 'commit')}
            notice={state.notice}
            error={state.error}
          />
        ) : (
          <SummaryStep step={step} result={state.result} onAgain={() => dispatch({ type: 'again' })} />
        )}
      </div>
    </div>
  );
}
