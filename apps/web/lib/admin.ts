import {
  AdminOverviewSchema,
  ModelSwitchSchema,
  type AdminModel,
  type AdminModelStat,
  type AdminOverview,
  type ModelSwitch,
} from '@nexus/shared';
import { apiRequest, type RequestOptions } from './api';
import { whenText, type TimeOptions } from './time';

/*
 * The admin page (Phase 9): what the server gives administrators, and how its numbers are put
 * in words. The server decides who may see it, from the sign-in token; the page only asks.
 */

/** Everything the admin page shows, with the models' calls over the last `days`. */
export function fetchAdminOverview(days: number, options?: RequestOptions): Promise<AdminOverview> {
  const query = new URLSearchParams({ days: String(days) });
  return apiRequest(`/api/v1/admin?${query.toString()}`, AdminOverviewSchema, options);
}

/** Switches a model off or on, for everyone. */
export function switchModel(change: ModelSwitch): Promise<ModelSwitch> {
  return apiRequest('/api/v1/admin/model-switches', ModelSwitchSchema, {
    method: 'POST',
    body: change,
  });
}

/** A share, 0 to 1, as a whole percentage: "42%". Below 1% but above 0, "under 1%". */
export function percentText(share: number): string {
  if (share > 0 && share < 0.01) return 'under 1%';
  return `${String(Math.round(share * 100))}%`;
}

/** Milliseconds as a person reads them: "420 ms", "1.8 s". */
export function durationText(ms: number | null): string {
  if (ms === null) return '–';
  if (ms < 1000) return `${String(Math.round(ms))} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/** A size in bytes, in MB as the free plan counts it: "48.2 MB". */
export function megabytesText(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The share of a model's calls that failed, or "–" with none. */
export function errorRateText(stat: AdminModelStat): string {
  if (stat.requests === 0) return '–';
  return percentText(stat.errors / stat.requests);
}

export type ModelState = 'off' | 'not_configured' | 'failing' | 'testing' | 'used_up' | 'ok';

/** Where a model stands, most important first: switched off, unusable, then its health. */
export function modelState(model: AdminModel): ModelState {
  if (!model.enabled) return 'off';
  if (!model.configured) return 'not_configured';
  if (model.breaker === 'open') return 'failing';
  if (model.breaker === 'half_open') return 'testing';
  if (model.exhaustedUntil !== null) return 'used_up';
  return 'ok';
}

/** A model's state in words: never by colour alone. */
export function modelStateText(model: AdminModel, now: Date, time: TimeOptions = {}): string {
  switch (modelState(model)) {
    case 'off':
      return 'Switched off';
    case 'not_configured':
      return 'No key set up';
    case 'failing':
      return 'Failing: tried again soon';
    case 'testing':
      return 'Being tested after failures';
    case 'used_up':
      return model.exhaustedUntil === null
        ? 'Limit reached'
        : `Limit reached, back ${whenText(model.exhaustedUntil, now, time)}`;
    case 'ok':
      return 'Answering';
  }
}

/** Today's free allowance left: low from 20% down, as the router starts saving it. */
export function allowanceState(headroom: number): 'ok' | 'low' | 'used_up' {
  if (headroom <= 0) return 'used_up';
  if (headroom <= 0.2) return 'low';
  return 'ok';
}

/** The allowance left in words, its state included: never by colour alone. */
export function allowanceText(headroom: number): string {
  switch (allowanceState(headroom)) {
    case 'used_up':
      return `${percentText(headroom)}, used up`;
    case 'low':
      return `${percentText(headroom)}, running low`;
    case 'ok':
      return percentText(headroom);
  }
}

/** The database's fill: from 80% it is nearly full, and the page says so. */
export function databaseState(bytes: number, limitBytes: number): 'ok' | 'near' | 'full' {
  const share = bytes / limitBytes;
  if (share >= 1) return 'full';
  if (share >= 0.8) return 'near';
  return 'ok';
}

/** The model a statistic is of, by name when the registry has it. */
export function statName(stat: AdminModelStat, models: readonly AdminModel[]): string {
  return models.find((model) => model.id === stat.model)?.name ?? stat.model;
}
