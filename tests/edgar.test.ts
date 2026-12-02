import { describe, it, expect, afterEach } from 'vitest';
import {
  selectRecentFilings,
  describeFilings,
  sinceDateFor,
  padCik,
  filingUrl,
  fetchRecentFilings,
  type RecentFilings,
} from '../lib/edgar';

const recent: RecentFilings = {
  form: ['4', '8-K', '10-Q', '4', 'S-8', '8-K', '6-K'],
  filingDate: ['2026-11-26', '2026-11-25', '2026-11-24', '2026-11-20', '2026-11-25', '2026-11-10', '2026-11-21'],
  accessionNumber: ['a-1', '0000950170-26-000123', 'c-3', 'd-4', 'e-5', 'f-6', 'g-7'],
  primaryDocument: ['x.xml', 'msft-8k.htm', 'q.htm', 'y.xml', 's8.htm', 'old.htm', 'k6.htm'],
  items: ['', '2.02,9.01', '', '', '', '5.02', ''],
};

describe('selectRecentFilings', () => {
  const picked = selectRecentFilings(recent, 789019, '2026-11-20');

  it('keeps only news forms on or after the since-date', () => {
    expect(picked.map((f) => f.form)).toEqual(['4', '8-K', '10-Q', '6-K', '4']);
  });

  it('drops forms outside NEWS_FORMS (S-8) and filings before the window', () => {
    expect(picked.find((f) => f.form === 'S-8')).toBeUndefined();
    expect(picked.find((f) => f.filingDate === '2026-11-10')).toBeUndefined();
  });

  it('sorts newest first and splits 8-K items', () => {
    expect(picked[0]!.filingDate).toBe('2026-11-26');
    expect(picked.find((f) => f.form === '8-K')!.items).toEqual(['2.02', '9.01']);
  });

  it('builds the Archives URL with the accession dashes removed', () => {
    expect(picked.find((f) => f.form === '8-K')!.url).toBe(
      'https://www.sec.gov/Archives/edgar/data/789019/000095017026000123/msft-8k.htm'
    );
  });
});

describe('describeFilings', () => {
  const lines = describeFilings('MSFT', selectRecentFilings(recent, 789019, '2026-11-20'));

  it('names 8-K items in plain English and drops 9.01 when a real item exists', () => {
    expect(lines).toContain(
      'MSFT filed an 8-K on 2026-11-25: Results of operations and financial condition (Item 2.02)'
    );
    expect(lines.join('\n')).not.toContain('9.01');
  });

  it('collapses Form 4s into one count line', () => {
    expect(lines.filter((l) => l.includes('Form 4'))).toEqual([
      'MSFT: 2 insider transaction reports (Form 4), latest 2026-11-26; buy/sell direction not parsed, do not infer it',
    ]);
  });

  it('labels foreign issuer forms', () => {
    expect(lines).toContain('MSFT filed a 6-K on 2026-11-21: Foreign issuer current report');
  });

  it('returns nothing for no filings (caller falls back, never invents news)', () => {
    expect(describeFilings('MSFT', [])).toEqual([]);
  });
});

describe('helpers', () => {
  it('pads CIK to 10 digits', () => {
    expect(padCik(789019)).toBe('0000789019');
  });

  it('computes the since-date in calendar days', () => {
    expect(sinceDateFor(new Date('2026-11-30T14:00:00Z'), 7)).toBe('2026-11-23');
  });

  it('filingUrl tolerates an accession with no dashes', () => {
    expect(filingUrl(1, '123', 'a.htm')).toBe('https://www.sec.gov/Archives/edgar/data/1/123/a.htm');
  });
});

describe('fetchRecentFilings honest degradation', () => {
  const saved = process.env.EDGAR_USER_AGENT;
  afterEach(() => {
    if (saved === undefined) delete process.env.EDGAR_USER_AGENT;
    else process.env.EDGAR_USER_AGENT = saved;
  });

  it('returns needs_user_agent with no User-Agent set, without any request', async () => {
    delete process.env.EDGAR_USER_AGENT;
    expect(await fetchRecentFilings('MSFT')).toEqual({
      ok: false,
      ticker: 'MSFT',
      reason: 'needs_user_agent',
    });
  });

  it('rejects a User-Agent with no contact email', async () => {
    process.env.EDGAR_USER_AGENT = 'StockPilot';
    const r = await fetchRecentFilings('MSFT');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('needs_user_agent');
  });
});
