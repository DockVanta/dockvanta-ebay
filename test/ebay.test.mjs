import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DockvantaApiClient,
  DockvantaEbayBridge,
  EbayClient,
  EbayOAuthClient,
  EbayOAuthError,
  buildEbayBulkPriceQuantityRequests,
  buildEbayShippingFulfillmentPayload,
  computeDockvantaWebhookSignature,
  mapEbayOrderToDockvantaOrder,
} from '../dist/esm/index.js';

function jsonResponse(body, init = {}) {
  const headers = new Headers(init.headers);
  if (!headers.has('content-type') && body !== undefined) {
    headers.set('content-type', 'application/json');
  }
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status: init.status ?? 200,
    statusText: init.statusText ?? 'OK',
    headers,
  });
}

test('EbayOAuthClient uses Basic auth, caches tokens, coalesces concurrent refreshes, and parses invalid_grant', async () => {
  let tokenCalls = 0;
  let now = 2_000_000;
  const oauth = new EbayOAuthClient({
    clientId: 'ebay_cid',
    clientSecret: 'ebay_csec',
    refreshToken: 'v^1.1#refresh',
    environment: 'sandbox',
    nowMs: () => now,
    fetch: async (url, init) => {
      tokenCalls += 1;
      assert.equal(url, 'https://api.sandbox.ebay.com/identity/v1/oauth2/token');
      const auth = new Headers(init.headers).get('authorization');
      assert.equal(auth, `Basic ${Buffer.from('ebay_cid:ebay_csec').toString('base64')}`);
      return jsonResponse({ access_token: `ebay_tok_${tokenCalls}`, expires_in: 7200 });
    },
  });

  const [t1, t2] = await Promise.all([oauth.getAccessToken(), oauth.getAccessToken()]);
  assert.equal(t1, 'ebay_tok_1');
  assert.equal(t2, 'ebay_tok_1');
  assert.equal(tokenCalls, 1);

  now += 7150 * 1000;
  const t3 = await oauth.getAccessToken();
  assert.equal(t3, 'ebay_tok_2');
  assert.equal(tokenCalls, 2);

  const badOAuth = new EbayOAuthClient({
    clientId: 'cid',
    clientSecret: 'csec',
    refreshToken: 'bad',
    fetch: async () => jsonResponse({ error: 'invalid_grant', error_description: 'Expired refresh token' }, { status: 400 }),
  });
  await assert.rejects(
    () => badOAuth.getAccessToken(),
    (err) => err instanceof EbayOAuthError && err.errorCode === 'invalid_grant' && !err.message.includes('csec'),
  );
});

test('EbayClient refreshes on 401, retries on 429, and chunks bulkUpdatePriceQuantity by 25', async () => {
  let oauthCalls = 0;
  let orderCalls = 0;
  const bulkBatches = [];

  const oauth = new EbayOAuthClient({
    clientId: 'cid',
    clientSecret: 'csec',
    refreshToken: 'rtok',
    fetch: async () => {
      oauthCalls += 1;
      return jsonResponse({ access_token: `tok_${oauthCalls}`, expires_in: 7200 });
    },
  });

  const ebay = new EbayClient({
    oauth,
    initialRetryDelayMs: 0,
    fetch: async (url, init) => {
      if (url.includes('/sell/fulfillment/v1/order/12-345')) {
        orderCalls += 1;
        if (orderCalls === 1) return jsonResponse({ errors: [] }, { status: 401 });
        if (orderCalls === 2) return jsonResponse({ errors: [] }, { status: 429, headers: { 'retry-after': '0' } });
        return jsonResponse({ orderId: '12-345', creationDate: '2026-12-09T00:00:00Z', lineItems: [] });
      }
      if (url.endsWith('/sell/inventory/v1/bulk_update_price_quantity')) {
        const body = JSON.parse(init.body);
        bulkBatches.push(body.requests.length);
        return jsonResponse({
          responses: body.requests.map((r) => ({ sku: r.sku, statusCode: 200 })),
        });
      }
      return jsonResponse({}, { status: 404 });
    },
  });

  const order = await ebay.getOrder('12-345');
  assert.equal(order.orderId, '12-345');
  assert.equal(oauthCalls, 2);
  assert.equal(orderCalls, 3);

  const items = Array.from({ length: 30 }, (_, i) => ({
    sku: `EBAY-${i + 1}`,
    shipToLocationAvailability: { quantity: i + 1 },
  }));
  const bulkRes = await ebay.bulkUpdatePriceQuantity(items);
  assert.deepEqual(bulkBatches, [25, 5]);
  assert.equal(bulkRes.responses.length, 30);
});

test('Order, stock, and shipping fulfillment mappers map eBay payloads cleanly', () => {
  const ebayOrder = {
    orderId: '05-12345-67890',
    creationDate: '2026-12-09T10:00:00Z',
    buyer: { username: 'buyer_1' },
    pricingSummary: {
      priceSubtotal: { value: '60.00', currency: 'USD' },
      deliveryCost: { value: '8.00', currency: 'USD' },
      priceDiscount: { value: '5.00', currency: 'USD' },
      tax: { value: '4.50', currency: 'USD' },
      total: { value: '67.50', currency: 'USD' },
    },
    fulfillmentStartInstructions: [
      {
        shippingStep: {
          shipTo: {
            fullName: 'Taylor SwiftBuyer',
            email: 'taylor@example.com',
            contactAddress: {
              addressLine1: '742 Evergreen Ter',
              city: 'Springfield',
              stateOrProvince: 'IL',
              postalCode: '62701',
              countryCode: 'US',
            },
          },
        },
      },
    ],
    lineItems: [
      { lineItemId: 'li_1', sku: 'EB-1', title: 'Cool Item', quantity: 2, lineItemCost: { value: '60.00', currency: 'USD' } },
    ],
  };

  const dvOrder = mapEbayOrderToDockvantaOrder(ebayOrder, {
    customerId: 'cust_1',
    warehouseId: 'wh_1',
    skuMap: { 'EB-1': { productId: 'prod_1', productUomId: 'uom_ea' } },
  });
  assert.equal(dvOrder.salesChannelType, 'ebay');
  assert.equal(dvOrder.orderNumber, '05-12345-67890');
  assert.equal(dvOrder.lines?.[0]?.unitPrice, 30);

  const stockReqs = buildEbayBulkPriceQuantityRequests(
    [{ sku: 'EB-1', known: true, available_qty: 12 }],
    { 'EB-1': ['offer_1'] },
  );
  assert.equal(stockReqs[0]?.shipToLocationAvailability?.quantity, 12);
  assert.equal(stockReqs[0]?.offers?.[0]?.offerId, 'offer_1');

  const shipReq = buildEbayShippingFulfillmentPayload(
    {
      trackingNumber: '94001112025550009',
      carrierName: 'usps',
      shipDate: '2026-12-09T17:00:00Z',
      lines: [{ sku: 'EB-1', quantity: 2 }],
    },
    ebayOrder,
  );
  assert.equal(shipReq.shippingCarrierCode, 'USPS');
  assert.equal(shipReq.lineItems[0]?.lineItemId, 'li_1');
});

test('DockvantaEbayBridge syncs orders, inventory, and dispatch tracking end-to-end', async () => {
  const dvCalls = [];
  const fulfillmentCalls = [];

  const oauth = new EbayOAuthClient({
    clientId: 'cid',
    clientSecret: 'csec',
    refreshToken: 'rtok',
    fetch: async () => jsonResponse({ access_token: 'ebay_access', expires_in: 7200 }),
  });

  const ebay = new EbayClient({
    oauth,
    fetch: async (url, init) => {
      if (url.endsWith('/sell/fulfillment/v1/order/10-20-30')) {
        return jsonResponse({
          orderId: '10-20-30',
          creationDate: '2026-12-09T09:00:00Z',
          lineItems: [{ lineItemId: 'li_10', sku: 'EB-10', title: 'Pack', quantity: 1, lineItemCost: { value: '19.99' } }],
        });
      }
      if (url.endsWith('/sell/inventory/v1/bulk_update_price_quantity')) {
        const body = JSON.parse(init.body);
        return jsonResponse({ responses: body.requests.map((r) => ({ sku: r.sku, statusCode: 200 })) });
      }
      if (url.endsWith('/sell/fulfillment/v1/order/10-20-30/shipping_fulfillment')) {
        fulfillmentCalls.push(JSON.parse(init.body));
        return new Response(null, {
          status: 201,
          headers: { location: 'https://api.ebay.com/sell/fulfillment/v1/order/10-20-30/shipping_fulfillment/ful_999' },
        });
      }
      return jsonResponse({}, { status: 404 });
    },
  });

  const dockvanta = new DockvantaApiClient({
    apiKey: 'dvk_ebay',
    fetch: async (url, init) => {
      const u = new URL(url);
      dvCalls.push({ pathname: u.pathname, headers: Object.fromEntries(new Headers(init.headers).entries()) });
      if (u.pathname === '/api/v1/orders') {
        return jsonResponse({ id: 'so_eb_1', orderNumber: '10-20-30', status: 'released', customerId: 'c1', warehouseId: 'w1' }, { status: 201 });
      }
      if (u.pathname === '/api/v1/availability') {
        return jsonResponse({ items: [{ sku: 'EB-10', known: true, available_qty: 42 }], as_of: '2026-12-09T17:00:00Z' });
      }
      return jsonResponse({}, { status: 404 });
    },
  });

  const bridge = new DockvantaEbayBridge({
    ebay,
    dockvanta,
    orderConfig: {
      customerId: 'c1',
      warehouseId: 'w1',
      skuMap: { 'EB-10': { productId: 'p1', productUomId: 'u1' } },
    },
  });

  const syncedOrder = await bridge.syncOrderToDockvanta('10-20-30');
  assert.equal(syncedOrder.id, 'so_eb_1');
  assert.equal(dvCalls[0].headers['x-dockvanta-idempotency-key'], 'ebay-order-10-20-30');

  const invRes = await bridge.syncInventoryToEbay({ skus: ['EB-10'] });
  assert.equal(invRes.updatedCount, 1);

  const secret = 'eb_wh_secret';
  const ts = 1765300300;
  const rawBody = JSON.stringify({
    eventType: 'order.dispatched',
    externalReference: '10-20-30',
    trackingNumber: '1Z999EBAY',
    carrierName: 'ups',
    lines: [{ sku: 'EB-10', quantity: 1 }],
  });
  const sig = computeDockvantaWebhookSignature(secret, ts, rawBody);

  const shipRes = await bridge.handleDockvantaDispatchWebhook({
    rawBody,
    signingSecret: secret,
    nowSeconds: ts + 2,
    headers: { 'x-dockvanta-timestamp': String(ts), 'x-dockvanta-signature': sig },
  });
  assert.equal(shipRes.orderId, '10-20-30');
  assert.equal(shipRes.fulfillmentId, 'ful_999');
  assert.equal(fulfillmentCalls[0].trackingNumber, '1Z999EBAY');
});
