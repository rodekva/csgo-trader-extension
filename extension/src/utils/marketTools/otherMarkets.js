// prices from other marketplaces, loaded by the background script because the files are on another domain
import { pricingProviders } from 'utils/static/pricing';

const MAX_AGE_MS = 6 * 60 * 60 * 1000;
const STORAGE_KEY = 'otherMarketPrices';
const markets = [pricingProviders.buff163, pricingProviders.csfloat, pricingProviders.youpin898]
  .map(({ name }) => name);

let loading = null;
let memory = null;

const loadMarket = (name) => fetch(`https://prices.csgotrader.app/latest/${name}.json`).then((response) => {
  if (!response.ok) throw new Error(`${name} prices: ${response.status}`);
  return response.json();
}).then((prices) => {
  const lowest = {};
  for (const [hash, { starting_at: startingAt }] of Object.entries(prices)) {
    if (startingAt?.price) lowest[hash] = startingAt.doppler ? startingAt : { price: startingAt.price };
  }
  return lowest;
});

const loadAll = async () => {
  if (memory === null) memory = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY] ?? null;
  if (memory && Date.now() - memory.loadedAt < MAX_AGE_MS) return memory;

  const loaded = await Promise.allSettled(markets.map(loadMarket));
  const prices = {};
  markets.forEach((name, index) => {
    if (loaded[index].status === 'fulfilled') prices[name] = loaded[index].value;
    else {
      console.log(loaded[index].reason);
      prices[name] = memory?.prices[name] ?? {};
    }
  });
  const isComplete = loaded.every(({ status }) => status === 'fulfilled');
  // tries again in ten minutes when a file could not be loaded
  const loadedAt = isComplete ? Date.now() : Date.now() - MAX_AGE_MS + 10 * 60 * 1000;
  memory = { loadedAt, prices };
  await chrome.storage.local.set({ [STORAGE_KEY]: memory });
  return memory;
};

// only for the background script, returns { buff163: { [hash]: { price, doppler } }, ... } in USD
const getOtherMarketPrices = async (hashes) => {
  if (loading === null) {
    loading = loadAll().finally(() => {
      loading = null;
    });
  }
  const { prices } = await loading;
  const picked = {};
  markets.forEach((name) => {
    picked[name] = {};
    hashes.forEach((hash) => {
      if (prices[name][hash]) picked[name][hash] = prices[name][hash];
    });
  });
  return picked;
};

// for content scripts
const askForOtherMarketPrices = (hashes) => new Promise((resolve) => {
  chrome.runtime.sendMessage({ otherMarketPrices: hashes }, (prices) => {
    if (chrome.runtime.lastError) console.log(chrome.runtime.lastError.message);
    resolve(prices ?? null);
  });
});

export { getOtherMarketPrices, askForOtherMarketPrices };
