// the requests that Steam's own new market pages make
import { getAppropriateFetchFunc } from 'utils/utilsModular';
import { getBuyerPrice, getSellerPrice, toInt } from 'utils/marketTools/marketMath';

const ACTIONS_URL = 'https://steamcommunity.com/market/actions';
const ORDER_BOOK_URL = 'https://steamcommunity.com/market/orderbook';
const LISTINGS_PER_REQUEST = 100;
const CONFIRMATION_POLL_MS = 2000;
const CONFIRMATION_TIMEOUT_MS = 2 * 60 * 1000;
const MOBILE_CONFIRMATION = 2;

const results = {
  ok: 1, invalidState: 11, needsConfirmation: 22, limitExceeded: 25, duplicate: 29, alreadyExists: 30, tooExpensive: 78, unavailable: 80, cooldown: 84,
};

const wait = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

class MarketError extends Error {
  constructor(message, { status, fatal = false } = {}) {
    super(message);
    this.status = status;
    // fatal errors affect every following request too, so lists of requests stop at them
    this.fatal = fatal;
  }
}

const readResponse = async (response) => {
  if (response.type === 'opaqueredirect' || response.status === 401) {
    throw new MarketError('You are signed out of Steam', { status: response.status, fatal: true });
  }
  if (response.status === 429) {
    throw new MarketError('Steam is limiting requests, try again in a few minutes', { status: 429, fatal: true });
  }
  if (!response.ok) throw new MarketError(`Steam answered with error ${response.status}`, { status: response.status });
  const { data } = await response.json();
  return data;
};

const query = (url, name, ...args) => {
  const address = new URL(url);
  address.searchParams.set('q', name);
  address.searchParams.set('qp', JSON.stringify(args));
  return getAppropriateFetchFunc()(address.href, {
    headers: { 'x-valve-request-type': 'queryAction' },
    credentials: 'include',
    redirect: 'manual',
  }).then(readResponse);
};

const mutate = (name, ...args) => getAppropriateFetchFunc()(ACTIONS_URL, {
  method: 'POST',
  headers: {
    'x-valve-request-type': 'mutationAction',
    'Content-Type': 'application/json; charset=utf-8',
  },
  body: JSON.stringify({ m: name, mp: args }),
  credentials: 'include',
  redirect: 'manual',
}).then(readResponse);

const getActiveListings = async () => {
  const items = [];
  let total = 0;
  do {
    // eslint-disable-next-line no-await-in-loop
    const page = await query(ACTIONS_URL, 'QueryMyListings', items.length, LISTINGS_PER_REQUEST, {
      category: 'active', bGetAllData: true,
    });
    if (page?.eResult !== results.ok) throw new MarketError('Steam could not load your listings');
    total = page.cTotal;
    if (page.rgItems.length === 0) break;
    items.push(...page.rgItems);
  } while (items.length < total);
  return items;
};

let billingInfo = null;
const getBillingInfo = () => {
  if (billingInfo === null) {
    billingInfo = query(ACTIONS_URL, 'QueryUserBillingInfo').catch((error) => {
      billingInfo = null;
      throw error;
    });
  }
  return billingInfo;
};

const feeCache = {};
const getFees = (appID, eCurrency) => {
  const key = `${appID}_${eCurrency}`;
  if (!feeCache[key]) {
    feeCache[key] = query(ACTIONS_URL, 'QueryFeeStructure', Number(appID), eCurrency).then((fees) => {
      if (!fees?.publisher_fee || !fees?.steam_fee) throw new MarketError('Steam did not send the market fees');
      return fees;
    }).catch((error) => {
      delete feeCache[key];
      throw error;
    });
  }
  return feeCache[key];
};

const getFullOrderBook = async (appID, hash) => {
  const response = await query(ORDER_BOOK_URL, 'Load', Number(appID), hash);
  const book = response?.data;
  if (!response?.success || !book) throw new MarketError('Steam has no order book for this item');
  return {
    eCurrency: book.eCurrency,
    buyCount: book.cBuyOrders,
    sellCount: book.cSellOrders,
    buy: book.rgCompactBuyOrders,
    sell: book.rgCompactSellOrders,
  };
};

const changeListingPrice = async (listing, sellerPrice) => {
  const answer = await mutate('UpdateSellListingPrice', listing.id, sellerPrice, listing.currencyID);
  const result = answer?.eResult === results.ok ? answer.eUpdateResult : answer?.eResult;
  if (result === results.ok) {
    return {
      needsConfirmation: !!answer.bRequiresConfirmation,
      onPhone: answer.eConfirmationMethod === MOBILE_CONFIRMATION,
    };
  }
  if (result === results.cooldown) {
    const minutes = Math.ceil((answer.csecCooldown ?? 0) / 60);
    throw new MarketError(minutes ? `Can be changed again in ${minutes} min` : 'Changed too recently');
  }
  if (result === results.tooExpensive) throw new MarketError('Above your wallet limit');
  if (result === results.unavailable) throw new MarketError('The listing is not available anymore');
  if (result === results.invalidState) throw new MarketError('This listing\'s price can\'t be changed');
  throw new MarketError(`Steam refused the change (${result ?? 'no answer'})`);
};

const removeActiveListing = async (listing) => {
  const answer = await mutate('CancelSellListing', listing.id);
  const result = typeof answer === 'object' && answer !== null ? answer.eResult : answer;
  if (result !== results.ok) throw new MarketError(`Steam refused to remove it (${result ?? 'no answer'})`);
};

// some regions have a tax on top of the market fees
const getBuyOrderTax = (price, quantity, fees, billing) => {
  const { tradefee_addtax: addsTax, tradefee_taxrate: taxRate = 0 } = billing.tax_rate ?? {};
  if (!addsTax || taxRate <= 0 || price * quantity < 3) return 0;
  const wallet = billing.wallet_info;
  const sellerPrice = getSellerPrice(price, fees, wallet);
  const marketFees = getBuyerPrice(sellerPrice, fees, wallet) - sellerPrice;
  return Math.floor((quantity * marketFees * taxRate) / 100 + 0.5);
};

const getBuyOrderError = (answer) => {
  if (answer?.bBelowMinimum) return 'The price is below the minimum that Steam allows';
  switch (answer?.eResult) {
    case results.limitExceeded: return 'Your buy orders together would be over Steam\'s limit for your wallet';
    case results.tooExpensive: return 'The price is above the most Steam allows per item';
    case results.duplicate:
    case results.alreadyExists: return 'You already have a buy order for this item, cancel it first';
    default: return `Steam refused the order (${answer?.eResult ?? 'no answer'})`;
  }
};

const placeBuyOrder = async ({
  appID, hash, price, quantity, tax, billing,
}, onConfirmationNeeded) => {
  const address = billing.billing_address ?? {};
  if (billing.require_billing_info && !address.address1) {
    throw new MarketError('Steam needs your billing address. Place one order with Steam\'s own Buy button first, then this will work.');
  }

  let confirmationID;
  let waitingSince = null;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await mutate('CreateBuyOrder', {
      appid: Number(appID),
      market_hash_name: hash,
      eCurrency: toInt(billing.wallet_info.wallet_currency),
      price_total: price * quantity,
      quantity,
      tradefee_tax: tax,
      confirmation_id: confirmationID,
      billing_address: address.address1 ? {
        first_name: address.firstname ?? '',
        last_name: address.lastname ?? '',
        address1: address.address1,
        address2: address.address2 ?? '',
        city: address.city ?? '',
        us_state: address.state ?? '',
        country_code: billing.country_code ?? '',
        postcode: address.postcode ?? '',
      } : undefined,
      bSaveAddress: false,
    });

    if (answer?.eResult === results.ok) return answer;
    if (answer?.eResult !== results.needsConfirmation || !answer.confirmation_id) {
      throw new MarketError(getBuyOrderError(answer));
    }
    if (waitingSince === null) {
      waitingSince = Date.now();
      onConfirmationNeeded(billing.confirmation_type === MOBILE_CONFIRMATION);
    }
    if (Date.now() - waitingSince > CONFIRMATION_TIMEOUT_MS) {
      throw new MarketError('The order was not confirmed in time');
    }
    confirmationID = answer.confirmation_id;
    // eslint-disable-next-line no-await-in-loop
    await wait(CONFIRMATION_POLL_MS);
  }
};

// does one thing at a time with a pause in between, since Steam blocks accounts that send too many requests
const runSlowly = async (items, action, {
  delay, onStart, onDone, onError, isStopped = () => false,
}) => {
  for (let i = 0; i < items.length; i += 1) {
    if (isStopped()) return { finished: false };
    if (onStart) onStart(items[i]);
    try {
      // eslint-disable-next-line no-await-in-loop
      const result = await action(items[i]);
      if (onDone) onDone(items[i], result);
    } catch (error) {
      if (onError) onError(items[i], error);
      if (error.fatal) return { finished: false, error };
    }
    // eslint-disable-next-line no-await-in-loop
    if (i < items.length - 1) await wait(delay);
  }
  return { finished: true };
};

export {
  getActiveListings, getBillingInfo, getFees, getFullOrderBook, changeListingPrice,
  removeActiveListing, placeBuyOrder, getBuyOrderTax, runSlowly,
};
