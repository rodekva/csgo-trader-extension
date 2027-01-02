import askPage from 'utils/marketTools/marketBridge';
import { getActiveListings, getBillingInfo, getFees } from 'utils/marketTools/marketAPI';
import {
  expandCompactOrders, getDemand, getListingsTotals, getNextSeller, getQueuePlace,
  getSalesSummary, getSellerPrice,
} from 'utils/marketTools/marketMath';
import { clearBooks, saveBook } from 'utils/marketTools/orderBooks';
import { openPriceDialog, openRemoveDialog, toListing } from 'utils/marketTools/listingActions';
import { askForOtherMarketPrices } from 'utils/marketTools/otherMarkets';
import {
  button, el, formatCount, formatPrice, plural, select,
} from 'utils/marketTools/marketUI';
import createBuyOrderForm from './buyOrderForm';
import {
  formatExtensionPrice, marketLinks, marketNames, updateCards,
} from './listingCards';

const PANEL_ID = 'cstItemTools';
const CSGO = 730;
const MAX_BOOK_ROWS = 500;

let options = {};
let panel = null;
let page = null;
let own = null;
let wallet = null;
let fees = null;
let otherPrices = null;
let cardSort = 'steam';
let loadedItem = null;
let loadedPrices = null;
let isBookOpen = false;

const getOwn = () => (own ?? []).filter(({ appID, hash }) => appID === page.appID && hash === page.hash);

const section = (title, ...content) => el('div', { class: 'cstSection' }, el('h3', {}, title), ...content);
const table = (headings, rows) => el(
  'table', { class: 'cstTable' },
  el('thead', {}, el('tr', {}, headings.map((heading) => el('th', { scope: 'col' }, heading)))),
  el('tbody', {}, rows),
);

const periodNames = {
  1: 'Last day', 7: '7 days', 30: '30 days', 90: '90 days',
};

const renderSales = () => {
  const { history, overview } = page;
  const prices = history.prices.map(({ time, price_median, purchases }) => (
    { time, price: Math.round(price_median * 100), purchases: Number(purchases) }
  ));
  const summary = getSalesSummary(prices, Date.now() / 1000);
  const lastDay = summary[0];
  const volume = Number(String(overview?.volume ?? '').replace(/\D/g, '')) || lastDay.sold;
  return section(
    'Sales',
    table(['', 'Sold', 'Average', 'Range'], summary.map(({
      days, sold, average, low, high,
    }) => el(
      'tr', {},
      el('th', { scope: 'row' }, periodNames[days]),
      el('td', {}, formatCount(sold)),
      el('td', {}, el('strong', {}, formatPrice(average, history.eCurrency))),
      el('td', { class: 'cstMuted' }, sold ? `${formatPrice(low, history.eCurrency)} – ${formatPrice(high, history.eCurrency)}` : '–'),
    ))),
    overview?.median ? el(
      'p', { class: volume < 5 ? 'cstWarning' : 'cstMuted' },
      `Steam's typical price of ${overview.median} comes from ${plural(volume, 'sale')} in the last day.`,
    ) : '',
  );
};

const renderDemand = ({ buy, sell, eCurrency }) => {
  const lowest = sell[0]?.price ?? null;
  const { total, realistic, biggestLevel } = getDemand(buy, lowest);
  if (total === 0) return section('Demand', el('p', {}, 'Nobody has a buy order for this item.'));
  return section(
    'Demand',
    el(
      'p', {}, el('strong', {}, formatCount(realistic)),
      lowest
        ? ` of ${formatCount(total)} buy requests are realistic, at ${formatPrice(Math.ceil(lowest / 2), eCurrency)} or more.`
        : ` buy requests, the best at ${formatPrice(buy[0].price, eCurrency)}.`,
    ),
    biggestLevel && lowest && biggestLevel.price * 2 < lowest && biggestLevel.quantity * 4 > total
      ? el('p', { class: 'cstMuted' }, `${formatCount(biggestLevel.quantity)} of them only offer ${formatPrice(biggestLevel.price, eCurrency)}.`) : '',
  );
};

const renderPosition = ({ buy, sell, eCurrency }) => {
  const mine = getOwn();
  const nextSeller = getNextSeller(sell, mine);
  const highestOrder = buy[0]?.price ?? null;
  const nowNet = highestOrder && fees ? getSellerPrice(highestOrder, fees, wallet) : null;
  const sellNow = nowNet ? el(
    'p', {}, 'Sell now: ', el('strong', {}, formatPrice(nowNet, eCurrency)),
    ` after fees, from the highest buy order of ${formatPrice(highestOrder, eCurrency)}.`,
  ) : '';

  if (mine.length === 0) {
    const waitNet = nextSeller && fees ? getSellerPrice(nextSeller.price, fees, wallet) : null;
    return section(
      'Selling this item', sellNow,
      waitNet ? el(
        'p', {}, 'Wait: ', el('strong', {}, formatPrice(waitNet, eCurrency)),
        ` after fees, if you match the cheapest listing of ${formatPrice(nextSeller.price, eCurrency)}.`,
      ) : '',
    );
  }

  const cheapest = mine.reduce((best, listing) => (listing.buyerPrice < best.buyerPrice ? listing : best));
  const place = getQueuePlace(sell, mine, cheapest.buyerPrice);
  const totals = getListingsTotals(mine);
  const onFinished = () => {
    clearBooks();
    own = null;
    loadedItem = null;
    askPage('refresh', { keys: [['listings'], ['market', 'orderbook']] }).catch((error) => console.log(error));
    panel.notice.replaceChildren(
      'Steam\'s own list on this page updates when you reload. ',
      button('Reload page', () => window.location.reload(), { kind: 'link' }),
    );
    // eslint-disable-next-line no-use-before-define
    loadDetails();
  };
  const canChange = mine.every((listing) => listing.eCurrency === eCurrency);
  return section(
    `Your ${plural(totals.count, 'item')} on sale`,
    el('p', { class: place.cheaper ? 'cstBad' : 'cstGood' }, place.cheaper
      ? `${plural(place.cheaper, 'item')} from other sellers ${place.cheaper === 1 ? 'is' : 'are'} cheaper than your ${formatPrice(cheapest.buyerPrice, eCurrency)}.`
      : `Yours are the cheapest at ${formatPrice(cheapest.buyerPrice, eCurrency)}.`),
    place.samePrice ? el('p', {}, `${plural(place.samePrice, 'item')} from others at the same price.`) : '',
    el('p', {}, nextSeller ? [
      'Next seller: ', el('strong', {}, formatPrice(nextSeller.price, eCurrency)),
      nextSeller.price > cheapest.buyerPrice
        ? ` (${formatPrice(nextSeller.price - cheapest.buyerPrice, eCurrency)} above you)` : '',
    ] : 'Nobody else is selling this item.'),
    sellNow,
    el(
      'p', {}, 'Wait: ', el('strong', {}, formatPrice(cheapest.sellerPrice, eCurrency)),
      ' each after fees at your price.',
      nowNet && cheapest.sellerPrice > nowNet ? ` That is ${formatPrice(cheapest.sellerPrice - nowNet, eCurrency)} more than selling now.` : '',
    ),
    el(
      'div', { class: 'cstBar' },
      button('Change all prices', () => openPriceDialog(mine, { allListings: own, onFinished }), { kind: 'primary', disabled: !canChange }),
      button('Remove all', () => openRemoveDialog(mine, { onFinished })),
    ),
  );
};

const renderBook = ({ buy, sell, eCurrency }) => {
  const ownPrices = new Set(getOwn().map(({ buyerPrice }) => buyerPrice));
  const side = (title, levels, isSell) => el(
    'div', { class: 'cstBookSide' },
    el('h4', {}, title),
    levels.length === 0 ? el('p', { class: 'cstMuted' }, 'None') : el(
      'div', { class: 'cstScroll', tabindex: '0', 'aria-label': title },
      table(['Price', 'Items', 'Total'], levels.slice(0, MAX_BOOK_ROWS).map(({ price, quantity, total }) => el(
        'tr', { class: isSell && ownPrices.has(price) ? 'cstOwn' : '' },
        el('td', {}, formatPrice(price, eCurrency), isSell && ownPrices.has(price) ? el('span', { class: 'cstMuted' }, ' you') : ''),
        el('td', {}, formatCount(quantity)),
        el('td', { class: 'cstMuted' }, formatCount(total)),
      ))),
    ),
  );
  return el(
    'details', {
      class: 'cstBook',
      open: isBookOpen,
      onToggle: (event) => {
        isBookOpen = event.target.open;
      },
    },
    el('summary', {}, `Full order book (${plural(sell.length, 'sell price')}, ${plural(buy.length, 'buy price')})`),
    el('div', { class: 'cstBookSides' }, side('For sale', sell, true), side('Buy orders', buy, false)),
  );
};

const renderOtherMarkets = (book) => {
  const links = Object.entries(marketNames).map(([name, title]) => {
    const usd = otherPrices?.[name]?.[page.hash]?.price;
    return usd ? el(
      'a', {
        href: marketLinks[name](page.hash), target: '_blank', rel: 'noopener noreferrer', class: 'cstMarketPrice',
      },
      el('span', { class: 'cstMuted' }, title),
      el('strong', {}, formatExtensionPrice(usd * options.exchangeRate, options.currency)),
    ) : null;
  }).filter(Boolean);
  if (links.length === 0) return '';
  const steamPrice = book?.sell[0]?.price ?? page.buckets.find(({ hash }) => hash === page.hash)?.lowest;
  const eCurrency = book?.eCurrency ?? page.history?.eCurrency ?? page.listings[0]?.eCurrency;
  return el(
    'div', { class: 'cstMarkets' },
    el('span', { class: 'cstMarketPrice' }, el('span', { class: 'cstMuted' }, 'Steam'), el('strong', {}, formatPrice(steamPrice, eCurrency))),
    links,
  );
};

const createPanel = () => {
  const content = el('div', { class: 'cstSections' });
  const markets = el('div');
  const bookHolder = el('div');
  const title = el('h2', {});
  const notice = el('p', { class: 'cstMessage', role: 'status' });
  const sortBar = el('div', { class: 'cstBar' }, el('label', { class: 'cstOption' }, 'Listings order ', select('Listings order', [
    ['steam', 'Steam\'s order'], ['stickers', 'Highest sticker value first'],
  ], cardSort, (sort) => {
    cardSort = sort;
    // eslint-disable-next-line no-use-before-define
    render();
  })), el('span', { class: 'cstMuted' }, 'Sorts the listings that are loaded so far'));
  const orderForm = section('Quick buy order', createBuyOrderForm(() => ({
    appID: page.appID,
    hash: page.hash,
    eCurrency: page.book?.eCurrency,
    topBuyOrder: page.book?.buy[0] ?? null,
    lowestListing: page.book?.sell[0] ?? null,
  })));
  const root = el('section', { id: PANEL_ID, class: 'cstPanel', 'aria-label': 'CS2 Trader item tools' }, title, markets, content, notice, bookHolder, orderForm, sortBar);
  return {
    root, title, content, markets, notice, bookHolder, orderForm, sortBar, drawn: null,
  };
};

const render = () => {
  if (!page || !panel) return;
  const book = page.book ? {
    eCurrency: page.book.eCurrency,
    buy: expandCompactOrders(page.book.buy),
    sell: expandCompactOrders(page.book.sell),
  } : null;

  if (options.marketListingStickerValues) {
    updateCards(page.listings, {
      buckets: page.buckets,
      otherPrices,
      sort: cardSort,
      options: { ...options, appID: page.appID },
    });
  }

  // Steam reloads the order book every few seconds, the panel is only redrawn when something is different
  const version = JSON.stringify([
    page.hash, page.book, page.history?.prices.length, page.overview, own?.map(({ id, sellerPrice }) => [id, sellerPrice]), !!fees, !!otherPrices,
  ]);
  if (panel.drawn === version) return;
  panel.drawn = version;

  panel.title.textContent = page.hash;
  panel.content.replaceChildren(...[
    // prices in different currencies can't be compared
    book && own && fees && getOwn().every(({ eCurrency }) => eCurrency === book.eCurrency) ? renderPosition(book) : '',
    page.history?.prices.length ? renderSales() : '',
    book ? renderDemand(book) : '',
  ].filter(Boolean));
  const scrollTops = [...panel.bookHolder.querySelectorAll('.cstScroll')].map(({ scrollTop }) => scrollTop);
  panel.bookHolder.replaceChildren(book ? renderBook(book) : '');
  panel.bookHolder.querySelectorAll('.cstScroll').forEach((element, index) => {
    element.scrollTop = scrollTops[index] ?? 0;
  });
  panel.markets.replaceChildren(renderOtherMarkets(book));
  panel.orderForm.hidden = !options.marketQuickBuyOrders || !book || !wallet;
  panel.sortBar.hidden = page.commodity || page.listings.length === 0 || page.appID !== CSGO || !options.marketListingStickerValues;
};

const loadDetails = () => {
  const item = `${page.appID}_${page.hash}`;
  if (page.book && loadedItem !== item) {
    loadedItem = item;
    // only works for signed in users, everyone else still gets the other sections
    getBillingInfo().then(async (billing) => {
      const [itemFees, listings] = await Promise.all([
        getFees(page.appID, page.book.eCurrency),
        own ?? getActiveListings().then((items) => items.map((listing) => toListing(listing))),
      ]);
      wallet = billing.wallet_info ?? null;
      fees = itemFees;
      own = listings;
      render();
    }).catch((error) => console.log(error));
  }

  const hashes = page.buckets.map(({ hash }) => hash);
  if (options.marketOtherPrices && page.appID === CSGO && loadedPrices !== hashes.join()) {
    loadedPrices = hashes.join();
    askForOtherMarketPrices(hashes).then((prices) => {
      otherPrices = prices;
      render();
    });
  }
};

const mountPanel = () => {
  const orderPanel = document.querySelector('[data-cst-order-panel]');
  if (orderPanel) {
    orderPanel.after(panel.root);
    return true;
  }
  const grid = document.querySelector('[data-cst-card-grid]');
  if (!grid) return false;
  // between Steam's order section and the filters, which is the first place above the listings with a heading before it
  let block = grid;
  const hasHeadingBefore = () => {
    for (let sibling = block.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      if (sibling.matches('h2') || sibling.querySelector('h2')) return true;
    }
    return false;
  };
  while (!hasHeadingBefore() && block.parentElement && block.parentElement !== document.body) block = block.parentElement;
  block.before(panel.root);
  return true;
};

// the listings have different margins on small and large screens, the tools above them follow those
const alignPanel = () => {
  const listings = panel?.root.nextElementSibling;
  if (!listings?.querySelector('[data-cst-card-grid]')) return;
  const { paddingLeft, paddingRight } = getComputedStyle(listings);
  panel.root.style.paddingLeft = paddingLeft;
  panel.root.style.paddingRight = paddingRight;
};
window.addEventListener('resize', alignPanel);

// called whenever the page changes, and every few seconds for the prices Steam updates on its own
const updateItemPage = async (storedOptions) => {
  options = storedOptions;
  const newPage = await askPage('getItemPage');
  if (!newPage.found) return;
  if (page && page.hash !== newPage.hash) {
    fees = page.appID === newPage.appID ? fees : null;
    panel?.notice.replaceChildren();
  }
  page = newPage;
  if (page.book) saveBook(page, page.book);

  if (options.marketItemInsights) {
    if (!panel) panel = createPanel();
    if (!panel.root.isConnected) {
      document.getElementById(PANEL_ID)?.remove();
      mountPanel();
    }
    alignPanel();
  } else if (!panel) panel = createPanel();
  loadDetails();
  render();
};

const removeItemPage = () => {
  panel?.root.remove();
  panel = null;
  page = null;
  own = null;
  loadedItem = null;
  loadedPrices = null;
  otherPrices = null;
};

export { updateItemPage, removeItemPage };
