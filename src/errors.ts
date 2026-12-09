/** Base error class for `@dockvanta/ebay`. */
export class DockvantaEbayError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** Raised when eBay connector or mapper configuration is invalid. */
export class EbayConfigError extends DockvantaEbayError {}

/** Raised when eBay OAuth refresh fails (for example `invalid_grant`). */
export class EbayOAuthError extends DockvantaEbayError {
  readonly status: number;
  readonly errorCode?: string;
  readonly errorDescription?: string;

  constructor(
    message: string,
    init: { status: number; errorCode?: string; errorDescription?: string },
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.status = init.status;
    this.errorCode = init.errorCode;
    this.errorDescription = init.errorDescription;
  }
}

/** Raised when an eBay Sell API call returns a non-2xx HTTP response. */
export class EbayApiError extends DockvantaEbayError {
  readonly status: number;
  readonly statusText: string;
  readonly body?: unknown;

  constructor(
    message: string,
    init: { status: number; statusText: string; body?: unknown },
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.status = init.status;
    this.statusText = init.statusText;
    this.body = init.body;
  }
}

/** Raised when DockVanta Public API v1 returns a non-2xx HTTP response. */
export class DockvantaApiError extends DockvantaEbayError {
  readonly status: number;
  readonly statusText: string;
  readonly code?: string;
  readonly requestId?: string;
  readonly body?: unknown;

  constructor(
    message: string,
    init: {
      status: number;
      statusText: string;
      code?: string;
      requestId?: string;
      body?: unknown;
    },
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.status = init.status;
    this.statusText = init.statusText;
    this.code = init.code;
    this.requestId = init.requestId;
    this.body = init.body;
  }
}
