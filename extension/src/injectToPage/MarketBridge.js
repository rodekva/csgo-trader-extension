// runs in the page context of the new market design, where the item data only exists in React
// it only reads: answers requests from utils/marketTools/marketBridge.js and marks elements with data attributes
(() => {
  const announce = () => document.dispatchEvent(new CustomEvent('csgoTraderMarketBridgeReady'));
  if (window.csgoTraderMarketBridge) {
    announce();
    return;
  }
  window.csgoTraderMarketBridge = true;

  const MAX_FIBER_DEPTH = 200;

  const getFiber = (element) => {
    const key = Object.keys(element).find((name) => name.startsWith('__reactFiber'));
    return key ? element[key] : null;
  };

  // closest React component above the element whose props match
  const findAbove = (element, matches) => {
    let fiber = getFiber(element);
    for (let depth = 0; fiber && depth < MAX_FIBER_DEPTH; depth += 1) {
      const props = fiber.memoizedProps;
      if (props && typeof props === 'object' && matches(props)) return fiber;
      fiber = fiber.return;
    }
    return null;
  };

  const findInPage = (selector, matches) => {
    for (const element of document.querySelectorAll(selector)) {
      const fiber = findAbove(element, matches);
      if (fiber) return fiber;
    }
    return null;
  };

  // the outermost DOM elements that a component renders
  const getElements = (fiber) => {
    const elements = [];
    const walk = (node) => {
      for (let child = node; child; child = child.sibling) {
        if (typeof child.type === 'string') elements.push(child.stateNode);
        else walk(child.child);
      }
    };
    if (typeof fiber.type === 'string') return [fiber.stateNode];
    walk(fiber.child);
    return elements;
  };

  let queryClient = null;
  const getQueryClient = () => {
    if (!queryClient) {
      const fiber = findInPage('div, button, a', (props) => typeof props.client?.getQueryCache === 'function');
      queryClient = fiber ? fiber.memoizedProps.client : null;
    }
    return queryClient;
  };

  const findQueries = (...keyStart) => {
    const client = getQueryClient();
    if (!client) return [];
    return client.getQueryCache().getAll().filter(
      ({ queryKey, state }) => state.data && keyStart.every((part, index) => queryKey[index] === part),
    );
  };

  const clearMarks = (attribute) => {
    document.querySelectorAll(`[${attribute}]`).forEach((element) => element.removeAttribute(attribute));
  };

  const markActiveListings = () => {
    let section = null;
    for (const element of document.querySelectorAll('button, a')) {
      if (findAbove(element, (props) => props.activeListing)) {
        section = findAbove(element, (props) => props.category === 'active' && props.queryResult);
        if (section) break;
      }
    }
    if (!section) return { found: false };

    const games = {};
    document.querySelectorAll('a').forEach((link) => {
      const row = findAbove(link, (props) => props.activeListing);
      const description = row?.memoizedProps.activeListing.description;
      const text = link.textContent.trim();
      if (description && text && text !== description.market_name && text !== description.name
        && /\/(app|search)/.test(link.href)) games[description.appid] = text;
    });

    const elements = getElements(section).filter((element) => element.isConnected);
    document.querySelectorAll('[data-cst-steam-listings]').forEach((element) => {
      if (!elements.includes(element)) element.removeAttribute('data-cst-steam-listings');
    });
    elements.forEach((element) => element.setAttribute('data-cst-steam-listings', ''));
    return { found: elements.length > 0, games };
  };

  const pickListing = (listing) => ({
    listingid: listing.listingid,
    unPrice: listing.unPrice,
    unFee: listing.unFee,
    eCurrency: listing.eCurrency,
    mine: !!listing.bMine,
    hash: listing.description?.market_hash_name,
    icon: listing.description?.icon_url,
    properties: (listing.asset?.asset_properties ?? []).map(({ propertyid, int_value, float_value }) => (
      { propertyid, int_value, float_value }
    )),
    accessories: (listing.asset?.asset_accessories ?? []).map((accessory) => ({
      hash: accessory.description?.market_hash_name,
      wear: accessory.parent_relationship_properties?.find(({ propertyid }) => propertyid === 4)?.float_value ?? 0,
    })),
  });

  // every listing of a skin, in the order Steam shows them, in both the grid and the list view
  // each one is wrapped in a link that does not take part in the layout, so its only child is the card
  const markCards = () => {
    const listings = [];
    const grids = new Set();
    document.querySelectorAll('a[style*="--display"][style*="contents"]').forEach((link) => {
      const card = link.firstElementChild;
      const inside = card?.querySelector('button, img');
      const fiber = inside && findAbove(inside, (props) => props.listing?.listingid);
      if (!fiber) return;
      const { listing } = fiber.memoizedProps;
      if (card.getAttribute('data-cst-card') !== listing.listingid) {
        card.setAttribute('data-cst-card', listing.listingid);
      }
      grids.add(link.parentElement);
      listings.push(pickListing(listing));
    });
    const [grid] = grids;
    if (grid && !grid.hasAttribute('data-cst-card-grid')) {
      clearMarks('data-cst-card-grid');
      grid.setAttribute('data-cst-card-grid', '');
    }
    return listings;
  };

  const getItemPage = () => {
    const root = findInPage('h1, h2, button, a', (props) => props.buckets && 'myOrders' in props)?.memoizedProps;
    if (!root) return { found: false };

    const orderPanel = findInPage('table, button', (props) => 'orderBook' in props && 'activeBucketID' in props);
    const visibleBooks = findQueries('market', 'orderbook')
      .filter((query) => query.queryKey[3] && query.getObserversCount() > 0);
    const hash = orderPanel?.memoizedProps.activeBucketID
      ?? visibleBooks[0]?.queryKey[3] ?? root.initialSelectedBucketID ?? root.buckets[0]?.bucket_id;

    if (orderPanel) {
      const [element] = getElements(orderPanel);
      if (element && !element.hasAttribute('data-cst-order-panel')) {
        clearMarks('data-cst-order-panel');
        element.setAttribute('data-cst-order-panel', '');
      }
    }

    const listings = markCards();
    const book = findQueries('market', 'orderbook', root.appid, hash)[0]?.state.data;
    const history = findQueries('market', 'pricehistory', root.appid, hash)[0]?.state.data;
    const overview = findQueries('MarketPriceOverview', 1, root.appid, hash)[0]?.state.data;

    return {
      found: true,
      appID: root.appid,
      hash,
      commodity: !!orderPanel,
      buckets: root.buckets.map(({ bucket_id, min_price, localized_name_inside_group }) => (
        { hash: bucket_id, lowest: parseInt(min_price) || null, name: localized_name_inside_group }
      )),
      book: book && {
        eCurrency: book.eCurrency,
        buyCount: book.cBuyOrders,
        sellCount: book.cSellOrders,
        buy: book.rgCompactBuyOrders,
        sell: book.rgCompactSellOrders,
      },
      history: history && { eCurrency: history.ecurrency, prices: history.prices },
      overview: overview && { median: overview.median_price, volume: overview.volume },
      listings,
    };
  };

  const refresh = ({ keys }) => {
    const client = getQueryClient();
    if (client) keys.forEach((queryKey) => client.invalidateQueries({ queryKey }));
    return { refreshed: !!client };
  };

  const handlers = { markActiveListings, getItemPage, refresh };

  document.addEventListener('csgoTraderMarketRequest', ({ detail }) => {
    const { id, type, params } = JSON.parse(detail);
    let response;
    try {
      response = { id, data: handlers[type](params ?? {}) };
    } catch (error) {
      response = { id, error: String(error) };
    }
    // strings cross between the page and the extension in every browser, objects do not in Firefox
    document.dispatchEvent(new CustomEvent('csgoTraderMarketResponse', { detail: JSON.stringify(response) }));
  });

  announce();
})();
