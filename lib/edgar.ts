// SEC EDGAR — the news input for Agent 1. Replaces the Perplexity scrape.
//
// Why EDGAR: filings are public-domain US government records, automated
// access is allowed under the SEC fair-access policy, and a filing is a
// fact that already happened (fits the retrospective-only copy rule).
//
// Fair access (https://www.sec.gov/os/accessing-edgar-data):
//   • declared User-Agent with a contact email — EDGAR_USER_AGENT in .env
//   • max 10 requests/second — we stay under ~7 with a serial limiter
//
// Honest degradation: no User-Agent, unknown ticker, or a failed fetch
// returns { ok: false, reason } — never an empty list posing as "no news".

const SEC_TICKERS_URL = 'https://www.sec.gov/files/company_tickers.json';
const SUBMISSIONS_URL = 'https://data.sec.gov/submissions';
const MIN_GAP_MS = 150;

// Forms worth surfacing as "news". Domestic issuers file 8-K/10-Q/10-K;
// foreign private issuers (e.g. BP) file 6-K/20-F. Beneficial-ownership
// schedules were renamed from "SC 13D/G" to "SCHEDULE 13D/G" in 2025.
export const NEWS_FORMS = new Set([
  '8-K', '8-K/A',
  '10-Q', '10-K', '10-K/A',
  '6-K', '20-F',
  '4',
  'S-1', 'S-3', '424B2', '424B5',
  'SC 13D', 'SC 13G', 'SCHEDULE 13D', 'SCHEDULE 13G',
  'DEF 14A',
]);

const FORM_LABELS: Record<string, string> = {
  '10-Q': 'Quarterly report',
  '10-K': 'Annual report',
  '10-K/A': 'Amended annual report',
  '6-K': 'Foreign issuer current report',
  '20-F': 'Foreign issuer annual report',
  'S-1': 'Registration statement',
  'S-3': 'Shelf registration statement',
  '424B2': 'Securities offering prospectus',
  '424B5': 'Securities offering prospectus',
  'SC 13D': 'Activist ownership stake (13D)',
  'SCHEDULE 13D': 'Activist ownership stake (13D)',
  'SC 13G': 'Passive ownership stake (13G)',
  'SCHEDULE 13G': 'Passive ownership stake (13G)',
  'DEF 14A': 'Proxy statement',
};

export const EIGHT_K_ITEMS: Record<string, string> = {
  '1.01': 'Entered a material definitive agreement',
  '1.02': 'Terminated a material definitive agreement',
  '1.03': 'Bankruptcy or receivership',
  '1.05': 'Material cybersecurity incident',
  '2.01': 'Completed an acquisition or disposition of assets',
  '2.02': 'Results of operations and financial condition',
  '2.03': 'Created a direct financial obligation',
  '2.04': 'Triggering event that accelerates an obligation',
  '2.05': 'Exit or disposal costs',
  '2.06': 'Material impairment',
  '3.01': 'Delisting notice or failure to meet listing rule',
  '3.02': 'Unregistered sale of equity securities',
  '3.03': "Material modification to shareholders' rights",
  '4.01': 'Change in certifying accountant',
  '4.02': 'Prior financial statements can no longer be relied on',
  '5.01': 'Change in control',
  '5.02': 'Director or officer departure, election or appointment',
  '5.03': 'Amended articles of incorporation or bylaws',
  '5.07': 'Shareholder vote results',
  '7.01': 'Regulation FD disclosure',
  '8.01': 'Other events',
  '9.01': 'Financial statements and exhibits',
};

export interface RecentFilings {
  form: string[];
  filingDate: string[];
  accessionNumber: string[];
  primaryDocument: string[];
  primaryDocDescription?: string[];
  items?: string[];
}

export interface Filing {
  form: string;
  filingDate: string;
  items: string[];
  url: string;
}

export type EdgarResult =
  | { ok: true; ticker: string; cik: number; filings: Filing[] }
  | {
      ok: false;
      ticker: string;
      reason: 'needs_user_agent' | 'unknown_ticker' | 'fetch_failed';
      detail?: string;
    };

// ---------- pure helpers (unit-tested) ----------

export function padCik(cik: number): string {
  return String(cik).padStart(10, '0');
}

export function filingUrl(cik: number, accession: string, doc: string): string {
  return `https://www.sec.gov/Archives/edgar/data/${cik}/${accession.replace(/-/g, '')}/${doc}`;
}

/** Filings on or after `sinceDate` (YYYY-MM-DD) whose form is in NEWS_FORMS, newest first. */
export function selectRecentFilings(
  recent: RecentFilings,
  cik: number,
  sinceDate: string
): Filing[] {
  const out: Filing[] = [];
  const n = recent.form.length;
  for (let i = 0; i < n; i++) {
    const form = recent.form[i];
    const date = recent.filingDate[i];
    if (!form || !date || date < sinceDate || !NEWS_FORMS.has(form)) continue;
    const items = (recent.items?.[i] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    out.push({
      form,
      filingDate: date,
      items,
      url: filingUrl(cik, recent.accessionNumber[i] ?? '', recent.primaryDocument[i] ?? ''),
    });
  }
  return out.sort((a, b) => (a.filingDate < b.filingDate ? 1 : a.filingDate > b.filingDate ? -1 : 0));
}

/**
 * One plain-English line per filing for the signal extractor. Form 4s are
 * collapsed into a single count line so insider paperwork can't crowd out
 * an 8-K. 9.01 (exhibits) is dropped when an 8-K has a substantive item.
 */
export function describeFilings(ticker: string, filings: Filing[]): string[] {
  const lines: string[] = [];
  const form4 = filings.filter((f) => f.form === '4');
  for (const f of filings) {
    if (f.form === '4') continue;
    if (f.form.startsWith('8-K')) {
      const substantive = f.items.filter((i) => i !== '9.01');
      const shown = substantive.length ? substantive : f.items;
      const what = shown.length
        ? shown.map((i) => `${EIGHT_K_ITEMS[i] ?? 'Item'} (Item ${i})`).join('; ')
        : 'Current report';
      lines.push(`${ticker} filed an ${f.form} on ${f.filingDate}: ${what}`);
    } else {
      lines.push(`${ticker} filed a ${f.form} on ${f.filingDate}: ${FORM_LABELS[f.form] ?? f.form}`);
    }
  }
  if (form4.length) {
    const latest = form4[0]!.filingDate;
    lines.push(
      `${ticker}: ${form4.length} insider transaction report${form4.length === 1 ? '' : 's'} (Form 4), latest ${latest}; buy/sell direction not parsed, do not infer it`
    );
  }
  return lines;
}

/** YYYY-MM-DD for `days` calendar days before `today` (UTC). */
export function sinceDateFor(today: Date, days: number): string {
  const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

// ---------- network (serial, rate-limited, declared User-Agent) ----------

let lastRequestAt = 0;
let tickerMap: Map<string, number> | null = null;

function userAgent(): string | null {
  const ua = process.env.EDGAR_USER_AGENT?.trim();
  return ua && /@/.test(ua) ? ua : null;
}

async function secGet(url: string, ua: string): Promise<unknown> {
  const wait = lastRequestAt + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequestAt = Date.now();
  const res = await fetch(url, {
    headers: { 'User-Agent': ua, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function cikFor(ticker: string, ua: string): Promise<number | null> {
  if (!tickerMap) {
    const raw = (await secGet(SEC_TICKERS_URL, ua)) as Record<
      string,
      { cik_str: number; ticker: string }
    >;
    tickerMap = new Map(Object.values(raw).map((r) => [r.ticker.toUpperCase(), r.cik_str]));
  }
  // SEC lists share classes with a dash (BRK-B); some feeds use a dot.
  const t = ticker.toUpperCase();
  return tickerMap.get(t) ?? tickerMap.get(t.replace('.', '-')) ?? null;
}

export async function fetchRecentFilings(
  ticker: string,
  lookbackDays = 7,
  today: Date = new Date()
): Promise<EdgarResult> {
  const ua = userAgent();
  if (!ua) return { ok: false, ticker, reason: 'needs_user_agent' };
  try {
    const cik = await cikFor(ticker, ua);
    if (cik === null) return { ok: false, ticker, reason: 'unknown_ticker' };
    const sub = (await secGet(`${SUBMISSIONS_URL}/CIK${padCik(cik)}.json`, ua)) as {
      filings?: { recent?: RecentFilings };
    };
    const recent = sub.filings?.recent;
    if (!recent?.form) {
      return { ok: false, ticker, reason: 'fetch_failed', detail: 'no filings.recent in response' };
    }
    return {
      ok: true,
      ticker,
      cik,
      filings: selectRecentFilings(recent, cik, sinceDateFor(today, lookbackDays)),
    };
  } catch (err) {
    return { ok: false, ticker, reason: 'fetch_failed', detail: (err as Error).message };
  }
}
