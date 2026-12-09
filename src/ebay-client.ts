import { EbayApiError, EbayConfigError } from './errors.js';
import { parseRetryAfterMs, sleepWithAbort } from './dockvanta-client.js';
import type { EbayEnvironment, EbayOAuthClient } from './oauth.js';

export const EBAY_API_ORIGINS: Record<EbayEnvironment, string> = {
  production: 'https://api.ebay.com',
  sandbox: 'https://api.sandbox.ebay.com',
};

export const MAX_EBAY_BULK_PRICE_QUANTITY = 25;

export interface EbayClientOptions {
  oauth: EbayOAuthClient;
  apiOrigin?: string;
  marketplaceId?: string;
  maxRetries?: number;
  initialRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  timeoutMs?: number;
  userAgent?: string;
  fetch?: typeof globalThis.fetch;
}

export interface EbayRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

export interface EbayMoney {
  value?: string;
  currency?: string;
}

export interface EbayOrderLineItem {
  lineItemId: string;
  sku?: string;
  title: string;
  quantity: number;
  lineItemCost?: EbayMoney;
  total?: EbayMoney;
  lineItemFulfillmentStatus?: string;
}

export interface EbayShipToAddress {
  fullName?: string;
  companyName?: string;
  email?: string;
  primaryPhone?: { phoneNumber?: string };
  contactAddress?: {
    addressLine1?: string;
    addressLine2?: string;
    city?: string;
    stateOrProvince?: string;
    postalCode?: string;
    countryCode?: string;
  };
}

export interface EbayOrder {
  orderId: string;
  legacyOrderId?: string;
  creationDate: string;
  orderFulfillmentStatus?: string;
  orderPaymentStatus?: string;
  buyer?: {
    username?: string;
    buyerRegistrationAddress?: EbayShipToAddress;
  };
  pricingSummary?: {
    priceSubtotal?: EbayMoney;
    deliveryCost?: EbayMoney;
    priceDiscount?: EbayMoney;
    tax?: EbayMoney;
    total?: EbayMoney;
  };
  fulfillmentStartInstructions?: Array<{
    shippingStep?: {
      shippingCarrierCode?: string;
      shippingServiceCode?: string;
      shipTo?: EbayShipToAddress;
    };
  }>;
  lineItems: EbayOrderLineItem[];
}

export interface EbayShippingFulfillmentRequest {
  lineItems: Array<{
    lineItemId: string;
    quantity: number;
  }>;
  shippedDate: string;
  shippingCarrierCode: string;
  trackingNumber: string;
}

export interface EbayBulkPriceQuantityRequestItem {
  sku: string;
  shipToLocationAvailability?: {
    quantity: number;
  };
  offers?: Array<{
    offerId: string;
    availableQuantity?: number;
    price?: { value: string; currency: string };
  }>;
}

export interface EbayBulkPriceQuantityResponse {
  responses: Array<{
    sku: string;
    statusCode: number;
    errors?: unknown[];
  }>;
}

/**
 * eBay Sell Fulfillment & Sell Inventory API client with automatic OAuth refresh and 429 backoff.
 */
export class EbayClient {
  readonly apiOrigin: string;
  readonly marketplaceId: string;
  private readonly oauth: EbayOAuthClient;
  private readonly maxRetries: number;
  private readonly initialRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly timeoutMs?: number;
  private readonly userAgent: string;
  private readonly fetchFn: typeof globalThis.fetch;

  constructor(options: EbayClientOptions) {
    if (!options || !options.oauth) {
      throw new EbayConfigError('EbayClient requires an EbayOAuthClient instance.');
    }
    const origin = (options.apiOrigin ?? EBAY_API_ORIGINS[options.oauth.environment]).trim().replace(/\/+$/, '');
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new EbayConfigError(`Invalid eBay apiOrigin "${origin}".`);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new EbayConfigError(`Unsupported eBay apiOrigin protocol "${parsed.protocol}".`);
    }

    this.oauth = options.oauth;
    this.apiOrigin = origin;
    this.marketplaceId = options.marketplaceId ?? 'EBAY_US';
    this.maxRetries = options.maxRetries ?? 3;
    this.initialRetryDelayMs = options.initialRetryDelayMs ?? 500;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? 30_000;
    this.timeoutMs = options.timeoutMs;
    this.userAgent = options.userAgent ?? '@dockvanta/ebay/0.1.0';
    this.fetchFn = options.fetch ?? globalThis.fetch;
  }

  async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    options?: EbayRequestOptions,
  ): Promise<{ data: T; headers: Headers }> {
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    const url = `${this.apiOrigin}${cleanPath}`;
    let forceTokenRefresh = false;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const accessToken = await this.oauth.getAccessToken({
        forceRefresh: forceTokenRefresh,
        signal: options?.signal,
      });
      forceTokenRefresh = false;

      const controller = new AbortController();
      const timeoutMs = options?.timeoutMs ?? this.timeoutMs;
      const timer = timeoutMs && timeoutMs > 0
        ? setTimeout(() => controller.abort(new Error(`eBay request timed out after ${timeoutMs}ms`)), timeoutMs)
        : undefined;
      const onCallerAbort = () => controller.abort(options?.signal?.reason);
      options?.signal?.addEventListener('abort', onCallerAbort, { once: true });

      try {
        const res = await this.fetchFn(url, {
          method,
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${accessToken}`,
            'X-EBAY-C-MARKETPLACE-ID': this.marketplaceId,
            'User-Agent': this.userAgent,
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...(options?.headers ?? {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });

        if (res.status === 401 && attempt === 0) {
          this.oauth.invalidate();
          forceTokenRefresh = true;
          continue;
        }

        if ((res.status === 429 || res.status === 503) && attempt < this.maxRetries) {
          const retryMs = parseRetryAfterMs(res.headers.get('retry-after')) ??
            Math.min(this.maxRetryDelayMs, this.initialRetryDelayMs * 2 ** attempt);
          await sleepWithAbort(retryMs, options?.signal);
          continue;
        }

        if (res.status === 204 || res.status === 201 && !res.headers.get('content-type')?.includes('json')) {
          return { data: undefined as T, headers: res.headers };
        }

        const text = await res.text();
        const parsed = text ? (JSON.parse(text) as unknown) : undefined;
        if (!res.ok) {
          throw new EbayApiError(
            `eBay API ${method} ${cleanPath} failed with HTTP ${res.status}`,
            { status: res.status, statusText: res.statusText, body: parsed },
          );
        }
        return { data: parsed as T, headers: res.headers };
      } finally {
        if (timer) clearTimeout(timer);
        options?.signal?.removeEventListener('abort', onCallerAbort);
      }
    }

    throw new EbayApiError(`eBay API ${method} ${cleanPath} exhausted retries`, {
      status: 429,
      statusText: 'Too Many Requests',
    });
  }

  async getOrders(
    params?: { filter?: string; limit?: number; offset?: number },
    options?: EbayRequestOptions,
  ): Promise<{ orders: EbayOrder[]; total?: number }> {
    const qs = new URLSearchParams();
    if (params?.filter) qs.set('filter', params.filter);
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    if (params?.offset !== undefined) qs.set('offset', String(params.offset));
    const query = qs.toString();
    const { data } = await this.request<{ orders: EbayOrder[]; total?: number }>(
      'GET',
      `/sell/fulfillment/v1/order${query ? `?${query}` : ''}`,
      undefined,
      options,
    );
    return data;
  }

  async getOrder(orderId: string, options?: EbayRequestOptions): Promise<EbayOrder> {
    const { data } = await this.request<EbayOrder>(
      'GET',
      `/sell/fulfillment/v1/order/${encodeURIComponent(orderId)}`,
      undefined,
      options,
    );
    return data;
  }

  async createShippingFulfillment(
    orderId: string,
    payload: EbayShippingFulfillmentRequest,
    options?: EbayRequestOptions,
  ): Promise<{ fulfillmentId?: string }> {
    const { data, headers } = await this.request<{ fulfillmentId?: string } | undefined>(
      'POST',
      `/sell/fulfillment/v1/order/${encodeURIComponent(orderId)}/shipping_fulfillment`,
      payload,
      options,
    );
    const location = headers.get('location') ?? '';
    const extractedId = location ? location.split('/').pop() : undefined;
    return { fulfillmentId: data?.fulfillmentId ?? extractedId };
  }

  async bulkUpdatePriceQuantity(
    requests: EbayBulkPriceQuantityRequestItem[],
    options?: EbayRequestOptions,
  ): Promise<EbayBulkPriceQuantityResponse> {
    if (requests.length === 0) {
      return { responses: [] };
    }
    const mergedResponses: EbayBulkPriceQuantityResponse['responses'] = [];
    for (let i = 0; i < requests.length; i += MAX_EBAY_BULK_PRICE_QUANTITY) {
      const chunk = requests.slice(i, i + MAX_EBAY_BULK_PRICE_QUANTITY);
      const { data } = await this.request<EbayBulkPriceQuantityResponse>(
        'POST',
        '/sell/inventory/v1/bulk_update_price_quantity',
        { requests: chunk },
        options,
      );
      if (Array.isArray(data?.responses)) {
        mergedResponses.push(...data.responses);
      }
    }
    return { responses: mergedResponses };
  }
}
