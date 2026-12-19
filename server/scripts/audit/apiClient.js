/**
 * HTTP client for the audit and seed scripts.
 *
 * Everything the audit does goes through the REAL API over the wire, for the
 * same reason the smoke test does: a service call that bypasses the router
 * proves nothing about authentication, authorization, validation, rate limits
 * or the response envelope — which is most of what an audit is checking.
 *
 * It keeps a per-actor cookie jar so refresh-token rotation behaves exactly as
 * it does in a browser, and records every request/response pair so a finding
 * can quote its own evidence rather than a remembered summary.
 */

export const DEFAULT_BASE = process.env.AUDIT_API_BASE ?? 'http://127.0.0.1:5000';
const PREFIX = process.env.AUDIT_API_PREFIX ?? '/api/v1';

/** Every request/response pair, in order, for the report. */
export const evidence = [];

/**
 * Rate-limit budget.
 *
 * The API allows RATE_LIMIT_MAX requests per window per IP and advertises the
 * remaining budget in the draft-7 `RateLimit` header. An audit issues far more
 * requests than one window holds, and the honest way through that is to WAIT
 * for the window rather than raise the limit — relaxing the guard would
 * invalidate the very thing being audited, and every 429 the harness earns is
 * also evidence that the protection works.
 *
 * So: read the budget off every response, and when it runs low, sleep until
 * the window resets.
 */
const RESERVE = 12;
let budget = { remaining: Infinity, resetAt: 0 };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readBudget(headers) {
  const header = headers?.get?.('ratelimit');
  if (!header) return;
  const remaining = /remaining=(\d+)/.exec(header)?.[1];
  const reset = /reset=(\d+)/.exec(header)?.[1];
  if (remaining !== undefined) budget.remaining = Number(remaining);
  if (reset !== undefined) budget.resetAt = Date.now() + Number(reset) * 1000;
}

async function waitForBudget() {
  if (budget.remaining > RESERVE) return;
  const waitMs = Math.max(0, budget.resetAt - Date.now()) + 1500;
  console.log(
    `  … rate-limit budget exhausted (${budget.remaining} left). Waiting ${Math.ceil(waitMs / 1000)}s for the window to reset rather than raising the limit.`,
  );
  await sleep(waitMs);
  budget = { remaining: Infinity, resetAt: 0 };
}

/** How much budget is left, for a runner that wants to report it. */
export function budgetRemaining() {
  return budget.remaining;
}

let recording = true;
export function pauseRecording() {
  recording = false;
}
export function resumeRecording() {
  recording = true;
}

function parseSetCookie(header) {
  // Node exposes multiple Set-Cookie headers through getSetCookie().
  const jar = {};
  for (const raw of header ?? []) {
    const [pair] = raw.split(';');
    const index = pair.indexOf('=');
    if (index === -1) continue;
    jar[pair.slice(0, index).trim()] = pair.slice(index + 1).trim();
  }
  return jar;
}

export class Actor {
  /**
   * @param {string} label  Shown in the evidence log, e.g. "vendorA".
   */
  constructor(label, { base = DEFAULT_BASE } = {}) {
    this.label = label;
    this.base = base;
    this.accessToken = null;
    this.cookies = {};
    this.user = null;
  }

  get cookieHeader() {
    const parts = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`);
    return parts.length ? parts.join('; ') : undefined;
  }

  /**
   * One request. Never throws on a non-2xx — an audit needs the failure body
   * as much as the success body, and a thrown 403 is a lost piece of evidence.
   */
  async request(method, path, { body, headers = {}, raw = false, query } = {}) {
    let url = path.startsWith('http')
      ? path
      : `${this.base}${path.startsWith('/api') ? '' : PREFIX}${path}`;

    if (query && Object.keys(query).length) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined || v === null) continue;
        qs.append(k, String(v));
      }
      url += (url.includes('?') ? '&' : '?') + qs.toString();
    }

    const requestHeaders = { Accept: 'application/json', ...headers };
    if (this.accessToken) requestHeaders.Authorization = `Bearer ${this.accessToken}`;
    const cookie = this.cookieHeader;
    if (cookie) requestHeaders.Cookie = cookie;

    let payload;
    if (raw !== false && raw !== undefined && raw !== null && body === undefined) {
      payload = raw;
    } else if (body !== undefined) {
      requestHeaders['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }

    await waitForBudget();

    const started = Date.now();
    let response;
    let text = '';
    let json = null;
    let networkError = null;

    try {
      response = await fetch(url, { method, headers: requestHeaders, body: payload });
      readBudget(response.headers);
      text = await response.text();
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      const setCookie = response.headers.getSetCookie?.() ?? [];
      Object.assign(this.cookies, parseSetCookie(setCookie));
    } catch (error) {
      networkError = error.message;
    }

    const record = {
      actor: this.label,
      method,
      url: url.replace(this.base, ''),
      status: response?.status ?? 0,
      code: json?.code ?? null,
      ms: Date.now() - started,
      requestBody: body ?? null,
      responseBody: json ?? (text ? text.slice(0, 500) : null),
      networkError,
    };
    if (recording) evidence.push(record);

    return {
      status: record.status,
      ok: response?.ok ?? false,
      body: json,
      text,
      code: json?.code ?? null,
      headers: response?.headers,
      networkError,
      record,
    };
  }

  get(path, options) {
    return this.request('GET', path, options);
  }
  post(path, body, options) {
    return this.request('POST', path, { ...options, body });
  }
  patch(path, body, options) {
    return this.request('PATCH', path, { ...options, body });
  }
  put(path, body, options) {
    return this.request('PUT', path, { ...options, body });
  }
  del(path, options) {
    return this.request('DELETE', path, options);
  }

  /**
   * Signs in, or registers if the account does not exist yet. Idempotent.
   *
   * LOGIN IS TRIED FIRST, deliberately. `authLimiter` sets
   * `skipSuccessfulRequests`, so a successful sign-in costs nothing against the
   * limit — while a re-run that starts with POST /auth/register spends one
   * failed 409 per account per run and eventually 429s the harness against its
   * own protection. Trying login first keeps a repeatable audit from needing
   * the rate limit relaxed, which would invalidate the thing being audited.
   *
   * THE OUTCOME IS NAMED, NOT INFERRED. `created: false` used to mean two
   * unrelated things — "signed in, the account was already there" and
   * "registration was refused" — and the caller had no way to tell them apart.
   * When VENDOR stopped being self-assignable, a 422 on a brand-new database
   * was therefore reported as "signed in (existed)", sending the reader hunting
   * for a stale account that had never existed. Each path now says which one it
   * took and carries the response that decided it.
   *
   * @returns {Promise<{created: boolean, outcome: 'SIGNED_IN'|'REGISTERED'|'LOGIN_FAILED'|'REGISTRATION_REFUSED', response: object, login: object, register: (object|null)}>}
   */
  async registerOrLogin({ firstName, lastName, email, password, phone, role, affiliateApplication }) {
    const loggedIn = await this.login(email, password);
    if (loggedIn.ok) {
      return { created: false, outcome: 'SIGNED_IN', response: loggedIn, login: loggedIn, register: null };
    }

    const registered = await this.post('/auth/register', {
      firstName,
      lastName,
      email,
      password,
      ...(phone ? { phone } : {}),
      ...(role ? { role } : {}),
      // "Affiliate" on Create Account: the only way an application is made.
      ...(affiliateApplication ? { affiliateApplication } : {}),
    });

    if (registered.status === 201) {
      this.accessToken = registered.body?.data?.accessToken ?? null;
      this.user = registered.body?.data?.user ?? null;
      return { created: true, outcome: 'REGISTERED', response: registered, login: loggedIn, register: registered };
    }

    /**
     * A 409 says the email is taken, so the account exists and it was the
     * SIGN-IN that failed — a changed password, a locked account. Anything else
     * is registration itself being refused, and the two need different fixes.
     */
    return {
      created: false,
      outcome: registered.status === 409 ? 'LOGIN_FAILED' : 'REGISTRATION_REFUSED',
      response: registered,
      login: loggedIn,
      register: registered,
    };
  }

  async login(email, password) {
    const response = await this.post('/auth/login', { email, password });
    if (response.ok) {
      this.accessToken = response.body?.data?.accessToken ?? null;
      this.user = response.body?.data?.user ?? null;
    }
    return response;
  }

  async logout() {
    const response = await this.post('/auth/logout', {});
    this.accessToken = null;
    this.cookies = {};
    return response;
  }
}

/** A signed-out client, for public endpoints and negative auth tests. */
export function anonymous(label = 'anonymous') {
  return new Actor(label);
}

export async function apiIsUp(base = DEFAULT_BASE) {
  try {
    const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(5000) });
    return response.ok;
  } catch {
    return false;
  }
}
