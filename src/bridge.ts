import {
  DockvantaApiClient,
  verifyDockvantaWebhookSignature,
  type DockvantaSaleOrderDetail,
  type HeaderMap,
} from './dockvanta-client.js';
import type { EbayClient } from './ebay-client.js';
import { EbayConfigError } from './errors.js';
import {
  buildEbayBulkPriceQuantityRequests,
  buildEbayShippingFulfillmentPayload,
  mapEbayOrderToDockvantaOrder,
  type DockvantaDispatchWebhookPayload,
  type EbayOrderMapperConfig,
} from './mappers.js';

export interface DockvantaEbayBridgeOptions {
  ebay: EbayClient;
  dockvanta: DockvantaApiClient;
  orderConfig: EbayOrderMapperConfig;
}

/**
 * Bidirectional sync bridge between eBay Sell APIs and DockVanta Public API v1.
 */
export class DockvantaEbayBridge {
  private readonly ebay: EbayClient;
  private readonly dockvanta: DockvantaApiClient;
  private readonly orderConfig: EbayOrderMapperConfig;

  constructor(options: DockvantaEbayBridgeOptions) {
    this.ebay = options.ebay;
    this.dockvanta = options.dockvanta;
    this.orderConfig = options.orderConfig;
  }

  /**
   * Fetches an eBay Fulfillment order and creates it idempotently in DockVanta WMS.
   */
  async syncOrderToDockvanta(
    orderId: string,
    options?: { correlationId?: string; idempotencyKey?: string },
  ): Promise<DockvantaSaleOrderDetail> {
    const order = await this.ebay.getOrder(orderId);
    const payload = mapEbayOrderToDockvantaOrder(order, this.orderConfig);
    return this.dockvanta.createOrder(payload, {
      idempotencyKey: options?.idempotencyKey ?? `ebay-order-${order.orderId}`,
      correlationId: options?.correlationId ?? `ebay:${order.orderId}`,
    });
  }

  /**
   * Queries DockVanta availability and updates eBay Inventory quantities in chunks of 25 SKUs.
   */
  async syncInventoryToEbay(input: {
    skus: string[];
    skuToOfferIds?: Record<string, string[]>;
  }): Promise<{ updatedCount: number }> {
    if (input.skus.length === 0) {
      return { updatedCount: 0 };
    }
    const availability = await this.dockvanta.getAvailability(input.skus);
    const requests = buildEbayBulkPriceQuantityRequests(availability.items, input.skuToOfferIds);
    const res = await this.ebay.bulkUpdatePriceQuantity(requests);
    return { updatedCount: res.responses.length || requests.length };
  }

  /**
   * Verifies a signed DockVanta dispatch webhook and creates an eBay shipping fulfillment with tracking.
   */
  async handleDockvantaDispatchWebhook(input: {
    rawBody: string | Buffer | Uint8Array;
    headers: HeaderMap;
    signingSecret: string;
    nowSeconds?: number;
  }): Promise<{ orderId: string; fulfillmentId?: string }> {
    const verified = verifyDockvantaWebhookSignature({
      rawBody: input.rawBody,
      headers: input.headers,
      signingSecret: input.signingSecret,
      nowSeconds: input.nowSeconds,
    });
    if (!verified.valid) {
      throw new EbayConfigError(`Invalid DockVanta webhook signature: ${verified.reason}`);
    }

    const bodyText = typeof input.rawBody === 'string'
      ? input.rawBody
      : Buffer.from(input.rawBody).toString('utf8');
    const event = JSON.parse(bodyText) as DockvantaDispatchWebhookPayload;
    const orderId = event.externalReference ?? event.orderNumber;
    if (!orderId) {
      throw new EbayConfigError('Unable to resolve eBay orderId from DockVanta webhook payload.');
    }

    const ebayOrder = await this.ebay.getOrder(orderId);
    const fulfillmentPayload = buildEbayShippingFulfillmentPayload(event, ebayOrder);
    const result = await this.ebay.createShippingFulfillment(orderId, fulfillmentPayload);
    return { orderId, fulfillmentId: result.fulfillmentId };
  }
}
