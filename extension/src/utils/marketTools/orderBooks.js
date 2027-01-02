import { getFullOrderBook, runSlowly } from 'utils/marketTools/marketAPI';
import { expandCompactOrders, getNextSeller } from 'utils/marketTools/marketMath';

const MAX_AGE_MS = 60 * 1000;
const LOOKUP_DELAY_MS = 1200;

const books = new Map();
const getKey = ({ appID, hash }) => `${appID}_${hash}`;

const saveBook = (item, book) => {
  const saved = {
    eCurrency: book.eCurrency,
    buy: expandCompactOrders(book.buy),
    sell: expandCompactOrders(book.sell),
    loadedAt: Date.now(),
  };
  books.set(getKey(item), saved);
  return saved;
};

const getBook = (item) => books.get(getKey(item)) ?? null;
// needed after the user's own listings change, since those are part of the order books
const clearBooks = () => books.clear();
const isFresh = (item) => Date.now() - (getBook(item)?.loadedAt ?? 0) < MAX_AGE_MS;

// one lookup per different item, however many of it are listed
const loadBooks = (items, { onLoaded, isStopped, force = false } = {}) => {
  const missing = [...new Map(items.map((item) => [getKey(item), item])).values()]
    .filter((item) => (force ? !isFresh(item) : !getBook(item)));
  // an old price must not be used for a price change, also not when the lookups stop early
  if (force) missing.forEach((item) => books.delete(getKey(item)));
  return runSlowly(missing, ({ appID, hash }) => getFullOrderBook(appID, hash), {
    delay: LOOKUP_DELAY_MS,
    isStopped,
    onDone: (item, book) => {
      saveBook(item, book);
      if (onLoaded) onLoaded(item);
    },
    onError: (item, error) => {
      console.log(`CS2 Trader: no order book for ${item.hash}`, error);
    },
  });
};

// adds what the order book says to the listings
// allListings has every listing of the user, so their own items never count as another seller
const addBookData = (listings, allListings = listings) => listings.map((listing) => {
  const book = getBook(listing);
  if (!book || book.eCurrency !== listing.eCurrency) return { ...listing, nextSeller: undefined };
  const own = allListings.filter((other) => getKey(other) === getKey(listing));
  return {
    ...listing,
    nextSeller: getNextSeller(book.sell, own),
    topBuyOrder: book.buy[0]?.price ?? null,
    marketLow: book.sell[0]?.price ?? listing.marketLow,
  };
});

export {
  saveBook, getBook, loadBooks, addBookData, clearBooks,
};
