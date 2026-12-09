'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const ebayPkg = require('../dist/cjs/index.js');

test('CommonJS build exports expected eBay connector symbols', () => {
  assert.equal(typeof ebayPkg.EbayOAuthClient, 'function');
  assert.equal(typeof ebayPkg.EbayClient, 'function');
  assert.equal(typeof ebayPkg.DockvantaEbayBridge, 'function');
  assert.equal(typeof ebayPkg.mapEbayOrderToDockvantaOrder, 'function');
  assert.equal(typeof ebayPkg.buildEbayShippingFulfillmentPayload, 'function');
});
