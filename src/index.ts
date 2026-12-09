export {
  DockvantaEbayError,
  EbayConfigError,
  EbayOAuthError,
  EbayApiError,
  DockvantaApiError,
} from './errors.js';

export {
  DEFAULT_DOCKVANTA_BASE_URL,
  MAX_AVAILABILITY_SKUS_PER_REQUEST,
  DOCKVANTA_WEBHOOK_SIGNATURE_HEADER,
  DOCKVANTA_WEBHOOK_TIMESTAMP_HEADER,
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  DockvantaApiClient,
  computeDockvantaWebhookSignature,
  verifyDockvantaWebhookSignature,
  lookupHeader,
  type HeaderMap,
  type DockvantaClientOptions,
  type DockvantaRequestOptions,
  type CreateDockvantaOrderLineRequest,
  type CreateDockvantaOrderRequest,
  type DockvantaSaleOrderDetail,
  type DockvantaAvailabilityItem,
  type DockvantaAvailabilityResponse,
} from './dockvanta-client.js';

export {
  EBAY_OAUTH_URLS,
  EbayOAuthClient,
  type EbayEnvironment,
  type EbayOAuthClientOptions,
  type EbayAccessToken,
} from './oauth.js';

export {
  EBAY_API_ORIGINS,
  MAX_EBAY_BULK_PRICE_QUANTITY,
  EbayClient,
  type EbayClientOptions,
  type EbayRequestOptions,
  type EbayMoney,
  type EbayOrderLineItem,
  type EbayShipToAddress,
  type EbayOrder,
  type EbayShippingFulfillmentRequest,
  type EbayBulkPriceQuantityRequestItem,
  type EbayBulkPriceQuantityResponse,
} from './ebay-client.js';

export {
  mapEbayOrderToDockvantaOrder,
  buildEbayBulkPriceQuantityRequests,
  buildEbayShippingFulfillmentPayload,
  type DockvantaOrderProductRef,
  type EbayOrderMapperConfig,
  type DockvantaDispatchWebhookPayload,
} from './mappers.js';

export {
  DockvantaEbayBridge,
  type DockvantaEbayBridgeOptions,
} from './bridge.js';
