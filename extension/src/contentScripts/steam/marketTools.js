// tools for the new design of the Steam Community Market
// the pages change without a full page load, so one script follows the user across all of them
import { removeActiveListings, updateActiveListings } from './marketTools/activeListings';
import { removeItemPage, updateItemPage } from './marketTools/itemPage';

const UPDATE_DELAY_MS = 300;
const PRICE_REFRESH_MS = 5000;

const settingKeys = [
  'marketListingsManager', 'marketNextSellerLookup', 'marketItemInsights',
  'marketListingStickerValues', 'marketOtherPrices', 'marketQuickBuyOrders',
];
const priceKeys = ['prices', 'pricingProvider', 'pricingMode', 'exchangeRate', 'currency'];
const storedKeys = [...settingKeys, ...priceKeys];

const pages = [
  {
    matches: (path) => /^\/market(\/activelistings)?\/?$/.test(path),
    isOn: (options) => options.marketListingsManager,
    update: updateActiveListings,
    remove: removeActiveListings,
  },
  {
    matches: (path) => /^\/market\/listings\/\d+\//.test(path),
    isOn: (options) => options.marketItemInsights || options.marketListingStickerValues,
    update: updateItemPage,
    remove: removeItemPage,
  },
];

// the old design defines this table on item pages and loads jQuery on all of them
const isOldDesign = () => document.querySelector('.market_listing_table_header, #BG_bottom .market_page_left') !== null;

const start = (options) => {
  let current = null;
  let currentPath = null;
  let timeout = null;
  let updating = false;
  let updateAgain = false;

  const update = async () => {
    timeout = null;
    if (updating) {
      updateAgain = true;
      return;
    }
    const path = window.location.pathname;
    const page = pages.find(({ matches, isOn }) => matches(path) && isOn(options)) ?? null;
    if (current && (page !== current || path !== currentPath)) current.remove();
    current = page;
    currentPath = path;
    if (!page) return;

    updating = true;
    try {
      await page.update(options);
    } catch (error) {
      console.log('CS2 Trader market tools:', error);
    }
    updating = false;
    if (updateAgain) {
      updateAgain = false;
      // eslint-disable-next-line no-use-before-define
      schedule();
    }
  };

  const schedule = () => {
    if (timeout === null) timeout = setTimeout(update, UPDATE_DELAY_MS);
  };

  new MutationObserver((mutations) => {
    const isOwnChange = mutations.every(({ target }) => target.nodeType === Node.ELEMENT_NODE
      && target.closest('.cstPanel, .cstOverlay, .cstCard'));
    if (!isOwnChange) schedule();
  }).observe(document.body, { childList: true, subtree: true });
  // the background script updates the prices while the page is open, right after installing it has none yet
  chrome.storage.onChanged.addListener((changes, area) => {
    const changedKeys = priceKeys.filter((key) => area === 'local' && changes[key]);
    changedKeys.forEach((key) => {
      options[key] = changes[key].newValue;
    });
    if (changedKeys.length) schedule();
  });
  setInterval(() => {
    if (!document.hidden) schedule();
  }, PRICE_REFRESH_MS);
  schedule();
};

if (!isOldDesign()) {
  chrome.storage.local.get(storedKeys, (stored) => {
    // settings that were never saved are on by default
    const options = { ...stored };
    settingKeys.forEach((key) => {
      options[key] = stored[key] ?? true;
    });
    start(options);
  });
}
