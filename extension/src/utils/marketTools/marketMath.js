// pure price, fee and order book calculations for the market tools
// every price is an integer in the smallest unit Steam uses (cents for USD)

const DAY_SECONDS = 24 * 60 * 60;
const FEE_RATE_EPSILON = 0.00001;

const toInt = (value, fallback = 0) => {
  const parsed = parseInt(value);
  return Number.isNaN(parsed) ? fallback : parsed;
};

// some currencies can only be listed in steps, such as whole rubles
const getPriceStep = (wallet) => ({
  floor: toInt(wallet?.wallet_market_minimum, 1) || 1,
  increment: toInt(wallet?.wallet_currency_increment, 1) || 1,
});

const snapToStep = (amount, { floor, increment }, roundUp) => {
  if (amount <= floor) return floor;
  const steps = roundUp ? Math.ceil(amount / increment) : Math.floor(amount / increment + 0.5);
  return Math.max(steps * increment, increment);
};

const getFee = (sellerPrice, fee, step) => {
  const rate = fee?.fee_rate ?? 0;
  if (rate <= FEE_RATE_EPSILON) return 0;
  const amount = snapToStep(Math.trunc(sellerPrice * rate), step, false);
  const cap = toInt(fee.fee_cap);
  return cap > 0 ? Math.min(amount, cap) : amount;
};

// what the buyer pays when the seller asks to receive sellerPrice
const getBuyerPrice = (sellerPrice, fees, wallet) => {
  if (sellerPrice <= 0) return 0;
  const step = getPriceStep(wallet);
  const base = snapToStep(sellerPrice, step, true);
  return base + getFee(base, fees?.publisher_fee, step) + getFee(base, fees?.steam_fee, step);
};

// the most the seller can receive without the buyer paying more than buyerPrice
// returns 0 when the price is below what Steam allows
const getSellerPrice = (buyerPrice, fees, wallet) => {
  const { floor, increment } = getPriceStep(wallet);
  const totalRate = (fees?.publisher_fee?.fee_rate ?? 0) + (fees?.steam_fee?.fee_rate ?? 0);
  let seller = snapToStep(Math.trunc(buyerPrice / (1 + totalRate)), { floor, increment }, true);

  while (getBuyerPrice(seller + increment, fees, wallet) <= buyerPrice) seller += increment;
  while (seller > floor && getBuyerPrice(seller, fees, wallet) > buyerPrice) {
    seller = Math.max(floor, seller - increment);
  }
  return getBuyerPrice(seller, fees, wallet) <= buyerPrice ? seller : 0;
};

// Steam sends order books as [price, quantity, price, quantity...], best price first
const expandCompactOrders = (compactOrders) => {
  const levels = [];
  let total = 0;
  for (let i = 0; i + 1 < (compactOrders?.length ?? 0); i += 2) {
    total += compactOrders[i + 1];
    levels.push({ price: compactOrders[i], quantity: compactOrders[i + 1], total });
  }
  return levels;
};

const removeOwnListings = (sellLevels, ownListings) => {
  const ownQuantities = {};
  ownListings.forEach(({ buyerPrice, quantity }) => {
    ownQuantities[buyerPrice] = (ownQuantities[buyerPrice] ?? 0) + quantity;
  });
  return sellLevels
    .map(({ price, quantity }) => ({ price, quantity: quantity - (ownQuantities[price] ?? 0) }))
    .filter(({ quantity }) => quantity > 0);
};

const getNextSeller = (sellLevels, ownListings) => removeOwnListings(sellLevels, ownListings)[0] ?? null;

// how many items from other sellers are cheaper than or level with the given price
const getQueuePlace = (sellLevels, ownListings, buyerPrice) => {
  return removeOwnListings(sellLevels, ownListings).reduce((place, { price, quantity }) => {
    if (price < buyerPrice) return { ...place, cheaper: place.cheaper + quantity };
    if (price === buyerPrice) return { ...place, samePrice: place.samePrice + quantity };
    return place;
  }, { cheaper: 0, samePrice: 0 });
};

// most buy orders on cheap items are far below the going price and will never be filled,
// so only the ones at half the lowest listing price or more count as realistic
const getDemand = (buyLevels, lowestListing) => {
  const total = buyLevels.reduce((sum, { quantity }) => sum + quantity, 0);
  const realistic = lowestListing
    ? buyLevels.reduce((sum, { price, quantity }) => (price * 2 >= lowestListing ? sum + quantity : sum), 0)
    : total;
  const biggestLevel = buyLevels.reduce(
    (biggest, level) => (biggest === null || level.quantity > biggest.quantity ? level : biggest), null,
  );
  return { total, realistic, biggestLevel };
};

// volume weighted averages, so a single odd sale does not move the price much
const getSalesSummary = (priceHistory, nowSeconds, dayRanges = [1, 7, 30, 90]) => {
  return dayRanges.map((days) => {
    const from = nowSeconds - days * DAY_SECONDS;
    let sold = 0;
    let value = 0;
    let low = null;
    let high = null;
    priceHistory.forEach(({ time, price, purchases }) => {
      if (time < from) return;
      sold += purchases;
      value += price * purchases;
      low = low === null ? price : Math.min(low, price);
      high = high === null ? price : Math.max(high, price);
    });
    return {
      days, sold, low, high, average: sold > 0 ? Math.round(value / sold) : null,
    };
  });
};

const getListingsTotals = (listings) => listings.reduce((totals, listing) => ({
  count: totals.count + listing.quantity,
  listed: totals.listed + listing.buyerPrice * listing.quantity,
  received: totals.received + listing.sellerPrice * listing.quantity,
}), { count: 0, listed: 0, received: 0 });

// the best known price from someone else, falls back to Steam's lowest price until the order book is loaded
const getGap = (listing) => {
  if (listing.nextSeller) return listing.buyerPrice - listing.nextSeller.price;
  if (listing.marketLow) return listing.buyerPrice - listing.marketLow;
  return null;
};

const isCheapest = (listing) => (listing.marketLow ? listing.buyerPrice <= listing.marketLow : null);

const listingSorts = {
  newest: { name: 'Newest first', compare: (a, b) => b.created - a.created },
  oldest: { name: 'Oldest first', compare: (a, b) => a.created - b.created },
  priceHigh: { name: 'Highest price', compare: (a, b) => b.buyerPrice - a.buyerPrice },
  priceLow: { name: 'Lowest price', compare: (a, b) => a.buyerPrice - b.buyerPrice },
  gapHigh: {
    name: 'Furthest above others',
    compare: (a, b) => (getGap(b) ?? -Infinity) - (getGap(a) ?? -Infinity) || 0,
  },
  game: {
    name: 'Game',
    compare: (a, b) => a.game.localeCompare(b.game) || a.name.localeCompare(b.name),
  },
  name: { name: 'Name', compare: (a, b) => a.name.localeCompare(b.name) },
};

const filterListings = (listings, { search = '', appID = '', position = '' }) => {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return listings.filter((listing) => {
    if (appID && String(listing.appID) !== String(appID)) return false;
    if (position === 'cheapest' && isCheapest(listing) !== true) return false;
    if (position === 'beaten' && isCheapest(listing) !== false) return false;
    const name = listing.name.toLowerCase();
    return words.every((word) => name.includes(word));
  });
};

const sortListings = (listings, sortKey) => {
  const { compare } = listingSorts[sortKey] ?? listingSorts.newest;
  return [...listings].sort(compare);
};

// keeps the order of the first listing of each item
const groupListings = (listings) => {
  const groups = new Map();
  listings.forEach((listing) => {
    const key = `${listing.appID}_${listing.hash}`;
    if (!groups.has(key)) groups.set(key, { key, listings: [] });
    groups.get(key).listings.push(listing);
  });
  return [...groups.values()];
};

// works out the new price of every listing before anything is sent to Steam
const planPriceChanges = (listings, {
  mode, price, keepCheapest, fees, wallet, now,
}) => listings.map((listing) => {
  const skip = (reason) => ({ listing, skip: reason });
  if (listing.canRepriceAt > now) return skip('cooldown');

  let target;
  if (mode === 'set') target = price;
  else {
    if (listing.nextSeller === undefined) return skip('notLoaded');
    if (listing.nextSeller === null) return skip('noOtherSeller');
    if (keepCheapest && listing.buyerPrice < listing.nextSeller.price) return skip('alreadyCheapest');
    target = mode === 'undercut'
      ? listing.nextSeller.price - getPriceStep(wallet).increment
      : listing.nextSeller.price;
  }

  const itemFees = fees[listing.appID];
  if (!itemFees) return skip('noFees');
  const sellerPrice = target > 0 ? getSellerPrice(target, itemFees, wallet) : 0;
  if (!sellerPrice) return skip('tooLow');
  if (sellerPrice === listing.sellerPrice) return skip('samePrice');
  return {
    listing,
    sellerPrice,
    buyerPrice: getBuyerPrice(sellerPrice, itemFees, wallet),
    belowBuyOrder: !!listing.topBuyOrder && target <= listing.topBuyOrder,
  };
});

// accepts both 1,234.56 and 1.234,56, returns null when it is not a price
const parsePrice = (text) => {
  const cleaned = String(text).replace(/[^0-9.,]/g, '');
  if (!/\d/.test(cleaned)) return null;
  const separatorIndex = Math.max(cleaned.lastIndexOf('.'), cleaned.lastIndexOf(','));
  const decimals = separatorIndex === -1 ? '' : cleaned.slice(separatorIndex + 1);
  // three digits after the only kind of separator means thousands, such as 1,000
  const hasDecimals = separatorIndex !== -1 && decimals.length <= 2;
  const whole = (hasDecimals ? cleaned.slice(0, separatorIndex) : cleaned).replace(/[.,]/g, '');
  return toInt(whole) * 100 + (hasDecimals ? toInt(decimals.padEnd(2, '0')) : 0);
};

export {
  getPriceStep, getBuyerPrice, getSellerPrice, expandCompactOrders, removeOwnListings,
  getNextSeller, getQueuePlace, getDemand, getSalesSummary, getListingsTotals, getGap,
  isCheapest, listingSorts, filterListings, sortListings, groupListings, planPriceChanges,
  parsePrice, toInt,
};
