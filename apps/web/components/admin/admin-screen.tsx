'use client';

import {
  ADMIN_STAT_DAYS,
  type AdminModel,
  type AdminOverview,
  type Evaluation,
} from '@nexus/shared';
import { ShieldCheckIcon } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { StatusPanel } from '@/components/status/status-panel';
import { Button, buttonVariants } from '@/components/ui/button';
import { ErrorState, LoadingState, Skeleton } from '@/components/ui/states';
import { Switch } from '@/components/ui/switch';
import {
  allowanceState,
  allowanceText,
  databaseState,
  durationText,
  errorRateText,
  fetchAdminOverview,
  megabytesText,
  modelState,
  modelStateText,
  percentText,
  statName,
  switchModel,
  type ModelState,
} from '@/lib/admin';
import { ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly error: unknown }
  | { readonly status: 'forbidden' }
  | { readonly status: 'ready'; readonly overview: AdminOverview; readonly at: Date };

const SPAN_LABEL: Readonly<Record<(typeof ADMIN_STAT_DAYS)[number], string>> = {
  1: 'Last day',
  7: '7 days',
  30: '30 days',
};

const STATE_DOT: Readonly<Record<ModelState, string>> = {
  off: 'bg-subtle-foreground/60',
  not_configured: 'bg-subtle-foreground/60',
  failing: 'bg-destructive',
  testing: 'bg-warning',
  used_up: 'bg-warning',
  ok: 'bg-success',
};

const FILL: Readonly<Record<'ok' | 'near' | 'full', string>> = {
  ok: 'bg-chart-bar',
  near: 'bg-warning',
  full: 'bg-destructive',
};

/** A bar for a share, 0 to 1, read out with its words. */
function Meter({
  label,
  share,
  text,
  state,
}: {
  readonly label: string;
  readonly share: number;
  readonly text: string;
  readonly state: 'ok' | 'near' | 'full';
}) {
  const percent = Math.round(Math.min(1, Math.max(0, share)) * 100);
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={text}
      className="block h-2 overflow-hidden rounded-full bg-surface-3"
    >
      <span
        className={cn('block h-full rounded-full', FILL[state])}
        style={{ width: `${String(percent)}%` }}
      />
    </span>
  );
}

const ALLOWANCE_FILL: Readonly<Record<'ok' | 'low' | 'used_up', 'ok' | 'near' | 'full'>> = {
  ok: 'ok',
  low: 'near',
  used_up: 'full',
};

/** Today's free allowance left, as a bar and in words. */
function Allowance({ label, headroom }: { readonly label: string; readonly headroom: number }) {
  return (
    <>
      <span className="w-full max-w-48">
        <Meter
          label={label}
          share={headroom}
          text={allowanceText(headroom)}
          state={ALLOWANCE_FILL[allowanceState(headroom)]}
        />
      </span>
      <span className="shrink-0 tabular-nums">{allowanceText(headroom)}</span>
    </>
  );
}

function ModelRow({
  model,
  at,
  busy,
  onSwitch,
}: {
  readonly model: AdminModel;
  readonly at: Date;
  readonly busy: boolean;
  readonly onSwitch: (model: AdminModel, enabled: boolean) => void;
}) {
  const id = useId();
  const state = modelState(model);
  return (
    <li className="py-3">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <label htmlFor={id} className="block truncate text-sm font-medium">
            {model.name}
          </label>
          <p className="text-[13px] text-muted-foreground">
            {model.providerName} · <span className="font-mono text-xs">{model.id}</span>
          </p>
          <p id={`${id}-state`} className="mt-1 flex items-center gap-1.5 text-[13px]">
            <span aria-hidden="true" className={cn('size-2 rounded-full', STATE_DOT[state])} />
            {modelStateText(model, at)}
          </p>
        </div>
        <Switch
          id={id}
          checked={model.enabled}
          disabled={busy}
          aria-describedby={`${id}-state`}
          onCheckedChange={(enabled) => {
            onSwitch(model, enabled);
          }}
        />
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[13px] sm:grid-cols-[auto_auto_1fr]">
        <div>
          <dt className="text-muted-foreground">Calls that succeeded</dt>
          <dd className="tabular-nums">
            {model.successRate === null ? 'None yet' : percentText(model.successRate)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Time to first word</dt>
          <dd className="tabular-nums">{durationText(model.latencyMs)}</dd>
        </div>
        <div className="col-span-2 sm:col-span-1">
          <dt className="text-muted-foreground">Free allowance left today</dt>
          <dd className="mt-1 flex items-center gap-2">
            <Allowance
              label={`${model.name}: free allowance left today`}
              headroom={model.headroom}
            />
          </dd>
        </div>
      </dl>
    </li>
  );
}

function StatsTable({ overview }: { readonly overview: AdminOverview }) {
  const { stats, models } = overview;
  if (stats.models.length === 0) {
    return (
      <p className="mt-3 rounded-xl border px-4 py-3 text-sm text-muted-foreground">
        No model was called in this time.
      </p>
    );
  }
  return (
    // Focusable, so the keyboard can scroll it sideways on a small screen.
    <div
      tabIndex={0}
      role="region"
      aria-label="Calls by model"
      className="mt-3 overflow-x-auto rounded-xl border px-4 pb-2 outline-none focus-visible:ring-3 focus-visible:ring-ring dark:focus-visible:ring-ring/50"
    >
      <table className="w-full min-w-[32rem] text-sm">
        <thead>
          <tr className="border-b text-left text-xs text-muted-foreground">
            <th scope="col" className="py-2 pr-4 font-medium">
              Model
            </th>
            <th scope="col" className="py-2 pr-4 text-right font-medium">
              Calls
            </th>
            <th scope="col" className="py-2 pr-4 text-right font-medium">
              Errors
            </th>
            <th scope="col" className="py-2 pr-4 text-right font-medium">
              p50
            </th>
            <th scope="col" className="py-2 text-right font-medium">
              p95
            </th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {stats.models.map((stat) => (
            <tr key={`${stat.provider}:${stat.model}`} className="border-b last:border-b-0">
              <th scope="row" className="py-1.5 pr-4 text-left font-normal">
                {statName(stat, models)}
              </th>
              <td className="py-1.5 pr-4 text-right">{stat.requests.toLocaleString()}</td>
              <td className="py-1.5 pr-4 text-right">
                {stat.errors.toLocaleString()}{' '}
                <span className="text-muted-foreground">({errorRateText(stat)})</span>
              </td>
              <td className="py-1.5 pr-4 text-right">{durationText(stat.p50LatencyMs)}</td>
              <td className="py-1.5 text-right">{durationText(stat.p95LatencyMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EvaluationCard({ evaluation }: { readonly evaluation: Evaluation }) {
  return (
    <li className="rounded-xl border p-4">
      <h3 className="text-sm font-medium">{evaluation.name}</h3>
      <p className="text-xs text-muted-foreground">
        Run on {evaluation.date} · <span className="font-mono">{evaluation.report}</span>
      </p>
      <dl className="mt-2 space-y-1 text-[13px]">
        {evaluation.measures.map((measure) => (
          <div key={measure.label} className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{measure.label}</dt>
            <dd className="text-right tabular-nums">{measure.value}</dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

/**
 * The admin page (Phase 9): the models with their health and free allowance, switched off or
 * on for everyone; their calls, errors and latency; the database's size; the latest
 * evaluations. Only an administrator's token gets the data: anyone else is told so.
 */
export function AdminScreen() {
  const [days, setDays] = useState<(typeof ADMIN_STAT_DAYS)[number]>(7);
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [switching, setSwitching] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<AdminModel | null>(null);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    fetchAdminOverview(days, { signal: controller.signal }).then(
      (overview) => {
        setLoad({ status: 'ready', overview, at: new Date() });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        // Only a refusal of this page: a missing second factor is a 403 too.
        setLoad(
          error instanceof ApiError && error.body?.code === 'forbidden'
            ? { status: 'forbidden' }
            : { status: 'failed', error },
        );
      },
    );
    return () => {
      controller.abort();
    };
  }, [days, attempt]);

  const applySwitch = async (model: AdminModel, enabled: boolean) => {
    setSwitching(model.id);
    setProblem('');
    setNotice('');
    try {
      await switchModel({ modelId: model.id, enabled });
      setLoad((current) =>
        current.status === 'ready'
          ? {
              ...current,
              overview: {
                ...current.overview,
                models: current.overview.models.map((item) =>
                  item.id === model.id
                    ? { ...item, enabled, switchedAt: new Date().toISOString() }
                    : item,
                ),
              },
            }
          : current,
      );
      setNotice(
        enabled
          ? `${model.name} is on again.`
          : `${model.name} is switched off. Chats that chose it get another model.`,
      );
      setConfirming(null);
    } catch (error) {
      setProblem(
        error instanceof ApiError && error.body !== null
          ? error.message
          : `${model.name} couldn’t be switched. Try again.`,
      );
      setConfirming(null);
    } finally {
      setSwitching(null);
    }
  };

  let body;
  if (load.status === 'loading') {
    body = (
      <LoadingState label="Loading the admin page…" className="mt-6 space-y-3">
        <Skeleton className="h-40" />
        <Skeleton className="h-64" />
      </LoadingState>
    );
  } else if (load.status === 'forbidden') {
    body = (
      <p role="alert" className="mt-6 rounded-xl border px-4 py-3 text-sm">
        This page is for administrators. Your account isn’t one.
      </p>
    );
  } else if (load.status === 'failed') {
    body = (
      <ErrorState
        title="The admin page couldn’t be loaded."
        error={load.error}
        className="mt-6"
        onRetry={() => {
          setLoad({ status: 'loading' });
          setAttempt((count) => count + 1);
        }}
      />
    );
  } else {
    const { overview, at } = load;
    const { database } = overview;
    const fill = database.bytes / database.limitBytes;
    const dbState = databaseState(database.bytes, database.limitBytes);
    const dbWord = dbState === 'full' ? 'Full' : dbState === 'near' ? 'Nearly full' : null;
    const dbText = `${megabytesText(database.bytes)} of ${megabytesText(database.limitBytes)}`;
    body = (
      <>
        {/* The API's health and version, moved here from the home page (review of 25 Dec 2026). */}
        <div className="mt-6">
          <StatusPanel />
        </div>
        <section aria-labelledby="admin-models" className="mt-8">
          <h2 id="admin-models" className="text-base font-semibold">
            Models
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Switching a model off applies to everyone at their next message: it is never chosen, and
            chats that chose it are answered by another and told so. One stays on.
          </p>
          <div className="mt-3 rounded-xl border px-4 py-1">
            <p className="flex items-center gap-3 border-b py-2.5 text-sm">
              <span className="shrink-0">Free allowance left today, all models</span>
              <Allowance
                label="Free allowance left today, all models"
                headroom={overview.capacityLeft}
              />
            </p>
            <ul className="divide-y">
              {overview.models.map((model) => (
                <ModelRow
                  key={model.id}
                  model={model}
                  at={at}
                  busy={switching !== null}
                  onSwitch={(target, enabled) => {
                    if (enabled) void applySwitch(target, true);
                    else setConfirming(target);
                  }}
                />
              ))}
            </ul>
          </div>
        </section>

        <section aria-labelledby="admin-calls" className="mt-8">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 id="admin-calls" className="text-base font-semibold">
              Calls, errors and latency
            </h2>
            <div role="group" aria-label="Over" className="flex gap-1">
              {ADMIN_STAT_DAYS.map((span) => (
                <Button
                  key={span}
                  size="sm"
                  variant={span === days ? 'secondary' : 'ghost'}
                  aria-pressed={span === days}
                  onClick={() => {
                    if (span === days) return;
                    setLoad({ status: 'loading' });
                    setDays(span);
                  }}
                >
                  {SPAN_LABEL[span]}
                </Button>
              ))}
            </div>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Every call: answers, titles, summaries and embeddings. Errors are calls that failed (an
            outage, a limit or a timeout); p50 and p95 are the times of the calls that answered.
          </p>
          <StatsTable overview={overview} />
        </section>

        <section aria-labelledby="admin-database" className="mt-8">
          <h2 id="admin-database" className="text-base font-semibold">
            Database
          </h2>
          <div className="mt-3 flex items-center gap-3 rounded-xl border px-4 py-3 text-sm">
            <span className="w-full max-w-64">
              <Meter
                label="Database size"
                share={fill}
                text={dbWord === null ? dbText : `${dbText}, ${dbWord}`}
                state={dbState}
              />
            </span>
            <span className="tabular-nums">
              {dbText} ({percentText(fill)})
            </span>
            {dbWord === null ? null : (
              <span className="shrink-0 text-xs font-medium text-muted-foreground">{dbWord}</span>
            )}
          </div>
          <p className="mt-2 text-[13px] text-muted-foreground">
            The free plan’s limit. Files in Storage count separately.
          </p>
        </section>

        <section aria-labelledby="admin-evaluations" className="mt-8">
          <h2 id="admin-evaluations" className="text-base font-semibold">
            Latest evaluations
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Measured by hand against real models; each report has the details.
          </p>
          <ul className="mt-3 grid gap-3 sm:grid-cols-2">
            {overview.evaluations.map((evaluation) => (
              <EvaluationCard key={evaluation.id} evaluation={evaluation} />
            ))}
          </ul>
        </section>
      </>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <h1 className="flex items-center gap-2 text-xl font-semibold">
        <ShieldCheckIcon aria-hidden="true" className="size-5 text-accent-text" />
        Admin
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        How the models and the free plans are holding up. Changes here apply to everyone.
      </p>
      <div role="status" className="mt-2 text-sm empty:hidden">
        {notice}
      </div>
      {problem === '' ? null : (
        <p role="alert" className="mt-2 text-sm text-destructive-text">
          {problem}
        </p>
      )}
      {body}

      <AlertDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open && switching === null) setConfirming(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>Switch off {confirming?.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            No one’s messages will use it until it is switched on again. Chats that chose it are
            answered by another model, and told so.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={switching !== null}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={switching !== null}
              className={buttonVariants({ variant: 'danger', size: 'lg' })}
              onClick={(event) => {
                // Stay open until the server has switched it.
                event.preventDefault();
                if (confirming) void applySwitch(confirming, false);
              }}
            >
              {switching === null ? 'Switch off' : 'Switching off…'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
