// Repeat-suppression — stops the same flat megacaps (MSFT/GOOGL/JPM…) from
// cluttering the briefing day after day. Tracks a per-ticker "quiet streak":
// consecutive runs where the name came back neutral + low-confidence. Once the
// streak crosses QUIET_SUPPRESS_DAYS the name is demoted to a collapsed "quiet"
// line in the email instead of the main sections. Any real signal (non-neutral
// OR confidence ≥ threshold) resets the streak to 0 and the name resurfaces.

import * as fs from 'fs';
import * as path from 'path';

import { THRESHOLDS } from '../config/thresholds';
import type { TickerBrief } from './scraper';

const DEFAULT_STATE_PATH = path.join(__dirname, '..', 'data', 'suppression-state.json');

interface QuietEntry {
  quiet_streak: number;
  last_updated: string;
  // Streak as it stood before `last_updated`'s run. Lets a same-day rerun
  // recompute from the right base instead of counting the day twice.
  prev_streak?: number;
}
type SuppressionState = Record<string, QuietEntry>;

function loadState(statePath: string): SuppressionState {
  if (!fs.existsSync(statePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf-8')) as SuppressionState;
  } catch {
    return {};
  }
}

function saveState(statePath: string, state: SuppressionState): void {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

function isQuiet(brief: TickerBrief): boolean {
  return (
    brief.signal === 'neutral' &&
    brief.confidence < THRESHOLDS.LOW_CONFIDENCE_THRESHOLD
  );
}

// The streak to build today's count on. A rerun for a date already recorded
// starts from the pre-run value so one day never counts twice.
function baseStreak(entry: QuietEntry | undefined, date: string): number {
  if (!entry) return 0;
  if (entry.last_updated !== date) return entry.quiet_streak;
  if (entry.prev_streak !== undefined) return entry.prev_streak;
  // Legacy entry written before prev_streak existed: a positive streak dated
  // today already includes today's increment.
  return Math.max(0, entry.quiet_streak - 1);
}

export interface SuppressionResult {
  // Tickers whose quiet streak has crossed the threshold — hide from main email.
  suppressed: string[];
  // Streak counts for the tickers evaluated this run (for the report).
  streaks: Record<string, number>;
}

// Update streaks from today's briefs and return which tickers are suppressed.
// `coreTickers` limits suppression to the fixed core — momentum-sleeve names are
// inherently "active" and never suppressed.
export function updateSuppression(
  briefs: TickerBrief[],
  coreTickers: Set<string>,
  date: string,
  statePath: string = DEFAULT_STATE_PATH
): SuppressionResult {
  const state = loadState(statePath);
  const suppressed: string[] = [];
  const streaks: Record<string, number> = {};

  for (const brief of briefs) {
    if (!coreTickers.has(brief.ticker)) continue; // core-only

    const prev = baseStreak(state[brief.ticker], date);
    const next = isQuiet(brief) ? prev + 1 : 0;
    state[brief.ticker] = { quiet_streak: next, last_updated: date, prev_streak: prev };
    streaks[brief.ticker] = next;

    if (next >= THRESHOLDS.QUIET_SUPPRESS_DAYS) suppressed.push(brief.ticker);
  }

  saveState(statePath, state);
  return { suppressed, streaks };
}
