import { EbayConfigError, EbayOAuthError } from './errors.js';

export type EbayEnvironment = 'production' | 'sandbox';

export const EBAY_OAUTH_URLS: Record<EbayEnvironment, string> = {
  production: 'https://api.ebay.com/identity/v1/oauth2/token',
  sandbox: 'https://api.sandbox.ebay.com/identity/v1/oauth2/token',
};

export interface EbayOAuthClientOptions {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  scopes?: string[];
  environment?: EbayEnvironment;
  tokenUrl?: string;
  expirySkewSeconds?: number;
  fetch?: typeof globalThis.fetch;
  nowMs?: () => number;
}

export interface EbayAccessToken {
  accessToken: string;
  tokenType: string;
  expiresInSeconds: number;
  expiresAtMs: number;
}

/**
 * eBay OAuth 2.0 refresh helper using HTTP Basic client credentials,
 * in-memory caching, and concurrent refresh coalescing.
 */
export class EbayOAuthClient {
  readonly environment: EbayEnvironment;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly refreshToken: string;
  private readonly scopes?: string[];
  private readonly tokenUrl: string;
  private readonly expirySkewMs: number;
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly nowMs: () => number;

  private cachedToken?: EbayAccessToken;
  private inFlight?: Promise<EbayAccessToken>;

  constructor(options: EbayOAuthClientOptions) {
    if (!options || typeof options !== 'object') {
      throw new EbayConfigError('EbayOAuthClient options object is required.');
    }
    const clientId = options.clientId?.trim();
    const clientSecret = options.clientSecret?.trim();
    const refreshToken = options.refreshToken?.trim();
    if (!clientId || !clientSecret || !refreshToken) {
      throw new EbayConfigError('EbayOAuthClient requires non-empty clientId, clientSecret, and refreshToken.');
    }

    this.environment = options.environment ?? 'production';
    const tokenUrl = (options.tokenUrl ?? EBAY_OAUTH_URLS[this.environment]).trim();
    let parsed: URL;
    try {
      parsed = new URL(tokenUrl);
    } catch {
      throw new EbayConfigError(`Invalid eBay tokenUrl "${tokenUrl}".`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new EbayConfigError(`Unsupported eBay tokenUrl protocol "${parsed.protocol}".`);
    }

    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.refreshToken = refreshToken;
    this.scopes = options.scopes?.map((s) => s.trim()).filter(Boolean);
    this.tokenUrl = tokenUrl;
    this.expirySkewMs = Math.max(0, options.expirySkewSeconds ?? 60) * 1000;
    this.fetchFn = options.fetch ?? globalThis.fetch;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  invalidate(): void {
    this.cachedToken = undefined;
  }

  async getAccessToken(options?: { forceRefresh?: boolean; signal?: AbortSignal }): Promise<string> {
    if (!options?.forceRefresh && this.cachedToken) {
      if (this.nowMs() + this.expirySkewMs < this.cachedToken.expiresAtMs) {
        return this.cachedToken.accessToken;
      }
    }

    if (!this.inFlight) {
      this.inFlight = this.exchangeRefreshToken(options?.signal).finally(() => {
        this.inFlight = undefined;
      });
    }

    const token = await this.inFlight;
    return token.accessToken;
  }

  private async exchangeRefreshToken(signal?: AbortSignal): Promise<EbayAccessToken> {
    const basic = Buffer.from(`${this.clientId}:${this.clientSecret}`, 'utf8').toString('base64');
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: this.refreshToken,
    });
    if (this.scopes && this.scopes.length > 0) {
      form.set('scope', this.scopes.join(' '));
    }

    const res = await this.fetchFn(this.tokenUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      signal,
    });

    const text = await res.text();
    let parsed: Record<string, unknown> | undefined;
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
    } catch {
      parsed = undefined;
    }

    if (!res.ok) {
      const errorCode = typeof parsed?.['error'] === 'string' ? parsed['error'] : undefined;
      const errorDescription =
        typeof parsed?.['error_description'] === 'string' ? parsed['error_description'] : undefined;
      throw new EbayOAuthError(
        `eBay OAuth refresh failed (${res.status}${errorCode ? `: ${errorCode}` : ''})`,
        { status: res.status, errorCode, errorDescription },
      );
    }

    const accessToken = typeof parsed?.['access_token'] === 'string' ? parsed['access_token'] : '';
    const tokenType = typeof parsed?.['token_type'] === 'string' ? parsed['token_type'] : 'User Access Token';
    const expiresInSeconds =
      typeof parsed?.['expires_in'] === 'number' && Number.isFinite(parsed['expires_in'])
        ? parsed['expires_in']
        : 7200;

    if (!accessToken) {
      throw new EbayOAuthError('eBay OAuth response did not contain access_token.', {
        status: res.status,
      });
    }

    const token: EbayAccessToken = {
      accessToken,
      tokenType,
      expiresInSeconds,
      expiresAtMs: this.nowMs() + expiresInSeconds * 1000,
    };
    this.cachedToken = token;
    return token;
  }
}
