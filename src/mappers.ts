import type {
  CreateDockvantaOrderLineRequest,
  CreateDockvantaOrderRequest,
  DockvantaAvailabilityItem,
} from './dockvanta-client.js';
import type {
  EbayBulkPriceQuantityRequestItem,
  EbayOrder,
  EbayShippingFulfillmentRequest,
} from './ebay-client.js';
import { EbayConfigError } from './errors.js';

export interface DockvantaOrderProductRef {
  productId: string;
  productUomId: string;
}

export interface EbayOrderMapperConfig {
  customerId: string;
  warehouseId: string;
  skuMap: Record<string, DockvantaOrderProductRef>;
  defaultStatus?: string;
}

export interface DockvantaDispatchWebhookPayload {
  eventType?: string;
  saleOrderId?: string;
  orderNumber?: string;
  externalReference?: string;
  trackingNumber?: string;
  carrierName?: string;
  shipDate?: string;
  lines?: Array<{
    sku: string;
    quantity: number;
  }>;
}

function toNum(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Maps an eBay Sell Fulfillment API Order to a DockVanta `POST /api/v1/orders` payload.
 */
export function mapEbayOrderToDockvantaOrder(
  order: EbayOrder,
  config: EbayOrderMapperConfig,
): CreateDockvantaOrderRequest {
  const customerId = config.customerId?.trim();
  const warehouseId = config.warehouseId?.trim();
  if (!customerId || !warehouseId) {
    throw new EbayConfigError('customerId and warehouseId are required to map eBay orders.');
  }

  const lines: CreateDockvantaOrderLineRequest[] = [];
  for (const item of order.lineItems ?? []) {
    const sku = item.sku?.trim();
    if (!sku) {
      throw new EbayConfigError(`eBay line item ${item.lineItemId} ("${item.title}") is missing a SKU.`);
    }
    const ref = config.skuMap[sku];
    if (!ref) {
      throw new EbayConfigError(`No DockVanta product mapping found for eBay SKU "${sku}".`);
    }

    const lineCostTotal = toNum(item.lineItemCost?.value);
    const qty = Math.max(1, item.quantity);
    const unitPrice = lineCostTotal !== undefined ? Number((lineCostTotal / qty).toFixed(4)) : undefined;

    lines.push({
      productId: ref.productId,
      productUomId: ref.productUomId,
      orderedQuantity: item.quantity,
      unitPrice,
      lineRevenueAmount: toNum(item.total?.value) ?? lineCostTotal,
      notes: item.title,
    });
  }

  const shipTo =
    order.fulfillmentStartInstructions?.[0]?.shippingStep?.shipTo ??
    order.buyer?.buyerRegistrationAddress;
  const addr = shipTo?.contactAddress;

  return {
    customerId,
    warehouseId,
    orderNumber: order.orderId,
    reference: order.legacyOrderId ?? order.orderId,
    recipientName: shipTo?.fullName ?? order.buyer?.username,
    recipientCompany: shipTo?.companyName,
    recipientPhone: shipTo?.primaryPhone?.phoneNumber,
    recipientEmail: shipTo?.email,
    status: config.defaultStatus,
    shipToAddressLine1: addr?.addressLine1,
    shipToAddressLine2: addr?.addressLine2,
    shipToCity: addr?.city,
    shipToStateOrProvince: addr?.stateOrProvince,
    shipToPostalCode: addr?.postalCode,
    shipToCountryCode: addr?.countryCode,
    fulfillmentMethod: 'parcel',
    salesChannelType: 'ebay',
    itemsSubtotalAmount: toNum(order.pricingSummary?.priceSubtotal?.value),
    shippingChargedAmount: toNum(order.pricingSummary?.deliveryCost?.value),
    discountAmount: toNum(order.pricingSummary?.priceDiscount?.value),
    taxAmount: toNum(order.pricingSummary?.tax?.value),
    orderTotalAmount: toNum(order.pricingSummary?.total?.value),
    orderTags: ['ebay'],
    lines,
  };
}

/**
 * Converts DockVanta availability into eBay Sell Inventory `bulkUpdatePriceQuantity` payloads.
 */
export function buildEbayBulkPriceQuantityRequests(
  availabilityItems: DockvantaAvailabilityItem[],
  skuToOfferIds?: Record<string, string[]>,
): EbayBulkPriceQuantityRequestItem[] {
  const requests: EbayBulkPriceQuantityRequestItem[] = [];
  for (const item of availabilityItems) {
    if (!item.known) continue;
    const qty = Math.max(0, Math.floor(Number(item.available_qty) || 0));
    const offerIds = skuToOfferIds?.[item.sku];
    const req: EbayBulkPriceQuantityRequestItem = {
      sku: item.sku,
      shipToLocationAvailability: { quantity: qty },
    };
    if (offerIds && offerIds.length > 0) {
      req.offers = offerIds.map((offerId) => ({ offerId, availableQuantity: qty }));
    }
    requests.push(req);
  }
  return requests;
}

/**
 * Builds an eBay Sell Fulfillment API `createShippingFulfillment` payload from a DockVanta dispatch webhook.
 */
export function buildEbayShippingFulfillmentPayload(
  event: DockvantaDispatchWebhookPayload,
  ebayOrder: EbayOrder,
): EbayShippingFulfillmentRequest {
  if (!event.trackingNumber?.trim() || !event.carrierName?.trim()) {
    throw new EbayConfigError('trackingNumber and carrierName are required for eBay shipping fulfillment.');
  }

  const requestedBySku = new Map<string, number>();
  for (const l of event.lines ?? []) {
    if (l.sku && l.quantity > 0) {
      requestedBySku.set(l.sku, (requestedBySku.get(l.sku) ?? 0) + l.quantity);
    }
  }

  const lineItems: Array<{ lineItemId: string; quantity: number }> = [];
  for (const item of ebayOrder.lineItems ?? []) {
    if (requestedBySku.size === 0) {
      lineItems.push({ lineItemId: item.lineItemId, quantity: item.quantity });
    } else if (item.sku && requestedBySku.has(item.sku)) {
      const want = requestedBySku.get(item.sku) ?? 0;
      const take = Math.min(want, item.quantity);
      if (take > 0) {
        lineItems.push({ lineItemId: item.lineItemId, quantity: take });
        requestedBySku.set(item.sku, want - take);
      }
    }
  }

  if (lineItems.length === 0) {
    throw new EbayConfigError('No matching eBay line items found to fulfill.');
  }

  return {
    lineItems,
    shippedDate: event.shipDate ?? new Date().toISOString(),
    shippingCarrierCode: event.carrierName.trim().toUpperCase(),
    trackingNumber: event.trackingNumber.trim(),
  };
}
