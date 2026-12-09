# @dockvanta/ebay

Official open-source TypeScript and Node.js eBay Sell API connector for the [DockVanta](https://dockvanta.com/) Warehouse Management System Public API v1.

- **Integration Guide:** [https://dockvanta.com/integrations/ebay/](https://dockvanta.com/integrations/ebay/)
- **Developer API Docs:** [https://dockvanta.com/developers/](https://dockvanta.com/developers/)

## Features

- **Zero runtime dependencies** — built natively on Node 18+ `fetch` and `node:crypto`
- **eBay OAuth 2.0 refresh helper** — HTTP Basic client-credential refresh token exchange with in-memory caching, concurrent refresh coalescing, and structured `invalid_grant` errors (`production` & `sandbox`)
- **eBay Sell Fulfillment & Inventory API client** — automatic bearer token injection, `401` refresh-and-retry, `429 Retry-After` backoff, and automatic 25-SKU chunking for `bulk_update_price_quantity`
- **Order, tracking & stock mappers** — maps eBay Fulfillment orders to DockVanta `POST /api/v1/orders`, DockVanta availability (`GET /api/v1/availability`) to eBay Inventory quantities, and signed DockVanta dispatch webhooks to `createShippingFulfillment`

## Installation

```bash
npm install @dockvanta/ebay
```

Requires **Node.js 18+**.

## Quick Start

```ts
import {
  DockvantaApiClient,
  DockvantaEbayBridge,
  EbayClient,
  EbayOAuthClient,
} from '@dockvanta/ebay';

const oauth = new EbayOAuthClient({
  clientId: process.env.EBAY_CLIENT_ID!,
  clientSecret: process.env.EBAY_CLIENT_SECRET!,
  refreshToken: process.env.EBAY_REFRESH_TOKEN!,
  environment: 'production',
});

const ebay = new EbayClient({ oauth, marketplaceId: 'EBAY_US' });
const dockvanta = new DockvantaApiClient({ apiKey: process.env.DOCKVANTA_API_KEY! });

const bridge = new DockvantaEbayBridge({
  ebay,
  dockvanta,
  orderConfig: {
    customerId: process.env.DOCKVANTA_CUSTOMER_ID!,
    warehouseId: process.env.DOCKVANTA_WAREHOUSE_ID!,
    skuMap: {
      'EBAY-SKU-01': { productId: 'prod_uuid', productUomId: 'uom_uuid' },
    },
  },
});

// Sync an eBay order into DockVanta WMS
await bridge.syncOrderToDockvanta('12-34567-89012');

// Push DockVanta availability back to eBay Inventory
await bridge.syncInventoryToEbay({ skus: ['EBAY-SKU-01'] });
```

## Development & Testing

```bash
npm install
npm run typecheck
npm test
```

## Support

- eBay Integration Guide: [https://dockvanta.com/integrations/ebay/](https://dockvanta.com/integrations/ebay/)
- DockVanta API Reference: [https://dockvanta.com/developers/](https://dockvanta.com/developers/)
- Website: [https://dockvanta.com/](https://dockvanta.com/)
- Support Email: [support@dockvanta.com](mailto:support@dockvanta.com)

## License

MIT © [DockVanta](https://dockvanta.com/)
