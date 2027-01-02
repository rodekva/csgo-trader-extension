// sticker values, patterns and price comparisons on the listing cards of skins
import {
  getBuffLink, getDopplerInfo, getPattern, getCSFloatMarketLink, getYoupinLink,
} from 'utils/utilsModular';
import { isDopplerInName } from 'utils/simpleUtils';
import { getPrice } from 'utils/pricing';
import { currencies } from 'utils/static/pricing';
import { el, formatPrice } from 'utils/marketTools/marketUI';

const PATTERN_PROPERTY = 1;
const CSGO = 730;

const marketNames = { buff163: 'Buff', csfloat: 'CSFloat', youpin898: 'Youpin' };
const marketLinks = { buff163: getBuffLink, csfloat: getCSFloatMarketLink, youpin898: getYoupinLink };

const formatExtensionPrice = (amount, currency) => `${currencies[currency].sign}${amount.toFixed(2)}`;

// same stickers with the same wear take one line
const getAccessories = (listing, options) => {
  const lines = new Map();
  let total = 0;
  let scraped = 0;
  listing.accessories.forEach(({ hash, wear }) => {
    if (!hash) return;
    const worn = Math.round(wear * 100);
    const key = `${hash}_${worn}`;
    const price = options.prices
      ? Number(getPrice(hash, null, options.prices, options.pricingProvider, options.pricingMode, options.exchangeRate, options.currency).price)
      : 0;
    total += price;
    if (worn > 0) scraped += 1;
    if (!lines.has(key)) {
      lines.set(key, {
        name: hash.replace(/^(Sticker|Charm|Patch) \| /, ''), worn, price, count: 0,
      });
    }
    lines.get(key).count += 1;
  });
  return { lines: [...lines.values()], total, scraped };
};

const getPatternInfo = (listing) => {
  const seed = Number(listing.properties.find(({ propertyid }) => propertyid === PATTERN_PROPERTY)?.int_value);
  const doppler = isDopplerInName(listing.hash) ? getDopplerInfo(listing.icon) : null;
  const pattern = Number.isNaN(seed) ? null : getPattern(listing.hash, seed);
  return { doppler, pattern };
};

const patternClasses = {
  fade: 'fadeGradient', marble_fade: 'marbleFadeGradient', case_hardened: 'caseHardenedGradient',
};
const patternNames = { marble_fade: 'Marble fade: ', case_hardened: 'Blue gem: ' };

const describeCard = (listing, { buckets, lowestPrices, options }) => {
  const isCSGO = options.appID === CSGO;
  const price = listing.unPrice + listing.unFee;
  const bucket = buckets.find(({ hash }) => hash === listing.hash);
  return {
    price,
    lowest: lowestPrices[listing.hash] ?? null,
    wearName: bucket?.name ?? 'same wear',
    accessories: isCSGO && options.marketListingStickerValues ? getAccessories(listing, options) : null,
    ...(isCSGO ? getPatternInfo(listing) : { doppler: null, pattern: null }),
  };
};

const renderCard = (listing, info, { otherPrices, options }) => {
  const {
    accessories, doppler, pattern, price, lowest, wearName,
  } = info;
  const parts = [];

  if (doppler && doppler.short !== '?') {
    const label = el('strong', { class: 'cstPhase' }, doppler.name);
    label.style.backgroundColor = `#${doppler.color}`;
    parts.push(el('div', {}, label));
    const phasePrices = Object.keys(marketNames)
      .map((name) => [marketNames[name], otherPrices?.[name]?.[listing.hash]?.doppler?.[doppler.name]])
      .filter(([, usd]) => usd);
    if (phasePrices.length) {
      parts.push(el('div', { class: 'cstMuted' }, phasePrices
        .map(([name, usd]) => `${name} ${formatExtensionPrice(usd * options.exchangeRate, options.currency)}`).join(' · ')));
    }
  }
  if (pattern) {
    parts.push(el('div', {}, patternNames[pattern.type] ?? '', el('strong', { class: patternClasses[pattern.type] }, pattern.value)));
  }
  if (accessories?.lines.length) {
    parts.push(el(
      'div', { class: 'cstStickers' },
      el(
        'div', {}, 'Stickers and charms ',
        el('strong', {}, accessories.total ? formatExtensionPrice(accessories.total, options.currency) : ''),
      ),
      el('ul', {}, accessories.lines.map(({
        name, worn, price: each, count,
      }) => el(
        'li', {},
        el('span', { class: 'cstStickerName', title: name }, name, count > 1 ? ` ×${count}` : ''),
        el('span', { class: 'cstMuted' }, [
          each ? formatExtensionPrice(each, options.currency) : '',
          worn ? `${worn}% worn` : '',
        ].filter(Boolean).join(' · ')),
      ))),
    ));
  }
  if (lowest) {
    const extra = price - lowest;
    parts.push(el(
      'div', { class: extra > 0 ? 'cstMuted' : 'cstGood' },
      extra > 0 ? `+${formatPrice(extra, listing.eCurrency)} over cheapest ${wearName}` : `Cheapest ${wearName}`,
    ));
  }
  return parts;
};

const updateCards = (listings, context) => {
  const { sort, buckets } = context;
  const lowestPrices = {};
  buckets.forEach(({ hash, lowest }) => {
    if (lowest) lowestPrices[hash] = lowest;
  });
  listings.forEach((listing) => {
    const price = listing.unPrice + listing.unFee;
    // Steam's per wear price can be a few minutes old
    if (price && (!lowestPrices[listing.hash] || price < lowestPrices[listing.hash])) lowestPrices[listing.hash] = price;
  });

  const described = listings.map((listing) => ({ listing, info: describeCard(listing, { ...context, lowestPrices }) }));
  described.forEach(({ listing, info }, index) => {
    const card = document.querySelector(`[data-cst-card="${CSS.escape(listing.listingid)}"]`);
    if (!card) return;
    const version = JSON.stringify([listing.listingid, info.lowest, info.accessories?.total, !!context.otherPrices]);
    let badge = card.querySelector(':scope .cstCard');
    if (badge?.dataset.version !== version) {
      badge?.remove();
      badge = el('div', { class: 'cstCard', 'data-version': version }, renderCard(listing, info, context));
      const details = card.lastElementChild ?? card;
      const isGridView = card.childElementCount > 1;
      // above the price in the grid view, below the whole listing in the list view
      if (isGridView) details.insertBefore(badge, details.lastElementChild);
      else details.append(badge);
    }
    const position = sort === 'stickers'
      // most valuable first, listings without stickers keep Steam's order after them
      // negative, so that the element which makes Steam load more listings stays at the end of the grid
      ? described.filter((other, otherIndex) => {
        const difference = (other.info.accessories?.total ?? 0) - (info.accessories?.total ?? 0);
        return difference > 0 || (difference === 0 && otherIndex < index);
      }).length - described.length
      : '';
    if (card.style.order !== String(position)) card.style.order = position;
  });
};

export {
  updateCards, marketNames, marketLinks, formatExtensionPrice,
};
