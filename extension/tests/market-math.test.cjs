const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const babel = require('@babel/core');

const filename = path.join(__dirname, '..', 'src', 'utils', 'marketTools', 'marketMath.js');
const { code } = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
  filename, configFile: false, babelrc: false, plugins: ['@babel/plugin-transform-modules-commonjs'],
});
const math = {};
// eslint-disable-next-line no-new-func
new Function('exports', code)(math);

const fees = {
  publisher_fee: { fee_rate: 0.10000000149011612, fee_cap: '0' },
  steam_fee: { fee_rate: 0.05, fee_cap: '0' },
};
const wallet = { wallet_market_minimum: '1', wallet_currency_increment: '1' };

test('fees match prices taken from real listings', () => {
  assert.equal(math.getBuyerPrice(110, fees, wallet), 126);
  assert.equal(math.getSellerPrice(126, fees, wallet), 110);
  assert.equal(math.getBuyerPrice(2022, fees, wallet), 2325);
  assert.equal(math.getSellerPrice(2325, fees, wallet), 2022);
});

test('the cheapest possible listing is 3 cents', () => {
  assert.equal(math.getBuyerPrice(1, fees, wallet), 3);
  assert.equal(math.getSellerPrice(3, fees, wallet), 1);
  assert.equal(math.getSellerPrice(2, fees, wallet), 0);
});

test('the seller price never makes the buyer pay more than asked, and is the best one that does not', () => {
  for (let price = 3; price <= 20000; price += 1) {
    const seller = math.getSellerPrice(price, fees, wallet);
    assert.ok(math.getBuyerPrice(seller, fees, wallet) <= price, `too expensive at ${price}`);
    assert.ok(math.getBuyerPrice(seller + 1, fees, wallet) > price, `not the best at ${price}`);
  }
});

test('currencies with larger steps stay on the step', () => {
  const stepped = { wallet_market_minimum: '100', wallet_currency_increment: '100' };
  for (let price = 300; price <= 50000; price += 100) {
    const seller = math.getSellerPrice(price, fees, stepped);
    assert.equal(seller % 100, 0);
    assert.ok(math.getBuyerPrice(seller, fees, stepped) <= price);
  }
});

const sellLevels = math.expandCompactOrders([126, 5, 162, 1, 165, 3]);
const own = Array.from({ length: 5 }, () => ({ buyerPrice: 126, quantity: 1 }));

test('own listings are left out of the next seller and the queue', () => {
  assert.deepEqual(math.getNextSeller(sellLevels, own), { price: 162, quantity: 1 });
  assert.deepEqual(math.getQueuePlace(sellLevels, own, 126), { cheaper: 0, samePrice: 0 });
  assert.deepEqual(math.getQueuePlace(sellLevels, own, 165), { cheaper: 1, samePrice: 3 });
  assert.equal(math.getNextSeller(sellLevels.slice(0, 1), own), null);
});

test('demand leaves out lowball buy orders', () => {
  const demand = math.getDemand(math.expandCompactOrders([89, 6, 63, 4, 5, 400]), 126);
  assert.equal(demand.total, 410);
  assert.equal(demand.realistic, 10);
  assert.equal(demand.biggestLevel.price, 5);
});

test('sales averages are weighted by the number sold', () => {
  const now = 100 * 86400;
  const history = [
    { time: now - 3600, price: 161, purchases: 1 },
    { time: now - 3 * 86400, price: 100, purchases: 9 },
    { time: now - 60 * 86400, price: 500, purchases: 2 },
  ];
  const [day, week, , quarter] = math.getSalesSummary(history, now);
  assert.deepEqual([day.sold, day.average], [1, 161]);
  assert.deepEqual([week.sold, week.average], [10, 106]);
  assert.equal(quarter.sold, 12);
  assert.equal(math.getSalesSummary([], now)[0].average, null);
});

const listing = (values) => ({
  id: '1',
  appID: 730,
  hash: 'A',
  name: 'A',
  game: 'CS2',
  quantity: 1,
  created: 1,
  buyerPrice: 126,
  sellerPrice: 110,
  marketLow: 126,
  canRepriceAt: 0,
  ...values,
});
const plan = (values, options) => math.planPriceChanges([listing(values)], {
  fees: { 730: fees }, wallet, now: 1000, ...options,
})[0];

test('price change plans', () => {
  const nextSeller = { price: 120, quantity: 1 };
  assert.equal(plan({ nextSeller }, { mode: 'undercut' }).buyerPrice, 119);
  assert.equal(plan({ nextSeller }, { mode: 'match' }).buyerPrice, 120);
  assert.equal(plan({}, { mode: 'set', price: 200 }).buyerPrice, 200);
  assert.equal(plan({}, { mode: 'set', price: 126 }).skip, 'samePrice');
  assert.equal(plan({}, { mode: 'set', price: 2 }).skip, 'tooLow');
  assert.equal(plan({ nextSeller: null }, { mode: 'undercut' }).skip, 'noOtherSeller');
  assert.equal(plan({}, { mode: 'undercut' }).skip, 'notLoaded');
  assert.equal(plan({ canRepriceAt: 2000 }, { mode: 'set', price: 200 }).skip, 'cooldown');
  assert.equal(plan({ nextSeller: { price: 162 } }, { mode: 'undercut', keepCheapest: true }).skip, 'alreadyCheapest');
  assert.equal(plan({ nextSeller: { price: 162 } }, { mode: 'undercut', keepCheapest: false }).buyerPrice, 161);
  assert.equal(plan({ topBuyOrder: 89 }, { mode: 'set', price: 80 }).belowBuyOrder, true);
});

test('totals, groups, filters and sorting', () => {
  const listings = [
    listing({ id: '1', created: 1 }),
    listing({
      id: '2', created: 3, buyerPrice: 200, sellerPrice: 174,
    }),
    listing({
      id: '3', created: 2, hash: 'B', name: 'Blue Case', appID: 440, game: 'TF2', marketLow: 100,
    }),
  ];
  assert.deepEqual(math.getListingsTotals(listings), { count: 3, listed: 452, received: 394 });
  assert.deepEqual(math.groupListings(listings).map((group) => group.listings.length), [2, 1]);
  assert.deepEqual(math.sortListings(listings, 'newest').map(({ id }) => id), ['2', '3', '1']);
  assert.deepEqual(math.sortListings(listings, 'gapHigh').map(({ id }) => id), ['2', '3', '1']);
  assert.deepEqual(math.filterListings(listings, { search: 'case blue' }).map(({ id }) => id), ['3']);
  assert.deepEqual(math.filterListings(listings, { position: 'beaten' }).map(({ id }) => id), ['2', '3']);
  assert.deepEqual(math.filterListings(listings, { appID: '440' }).map(({ id }) => id), ['3']);
});

test('typed prices', () => {
  assert.equal(math.parsePrice('1.26'), 126);
  assert.equal(math.parsePrice('$1,234.5'), 123450);
  assert.equal(math.parsePrice('1.234,56€'), 123456);
  assert.equal(math.parsePrice('1,000'), 100000);
  assert.equal(math.parsePrice('5'), 500);
  assert.equal(math.parsePrice('.05'), 5);
  assert.equal(math.parsePrice('abc'), null);
});
