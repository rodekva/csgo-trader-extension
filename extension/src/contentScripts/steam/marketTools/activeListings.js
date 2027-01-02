import askPage from 'utils/marketTools/marketBridge';
import { getActiveListings } from 'utils/marketTools/marketAPI';
import {
  filterListings, getGap, getListingsTotals, groupListings, isCheapest, listingSorts, sortListings,
} from 'utils/marketTools/marketMath';
import { addBookData, clearBooks, loadBooks } from 'utils/marketTools/orderBooks';
import {
  getListingURL, openPriceDialog, openRemoveDialog, toListing,
} from 'utils/marketTools/listingActions';
import {
  button, el, formatPrice, plural, select,
} from 'utils/marketTools/marketUI';

const PANEL_ID = 'cstActiveListings';

const state = {
  listings: null,
  error: null,
  games: {},
  selected: new Set(),
  expanded: new Set(),
  filters: { search: '', appID: '', position: '' },
  sort: 'newest',
  grouped: true,
  showSteamList: false,
  loading: false,
  loadingPrices: false,
  loadedFor: null,
};
let panel = null;
let options = {};

const getVisible = () => sortListings(filterListings(state.listings ?? [], state.filters), state.sort);
const getSelected = () => (state.listings ?? []).filter(({ id }) => state.selected.has(id));

const getPriceKind = (listing) => {
  const cheapest = isCheapest(listing);
  if (cheapest === null) return '';
  return cheapest ? 'cstGood' : 'cstBad';
};

const cell = (label, ...content) => el('div', { class: 'cstCell' }, el('span', { class: 'cstMuted' }, label), ...content);

const getNextSellerText = (listing) => {
  if (listing.nextSeller === undefined) return options.marketNextSellerLookup ? '…' : '–';
  return listing.nextSeller === null ? 'None' : formatPrice(listing.nextSeller.price, listing.eCurrency);
};

const getGapText = (listing) => {
  const gap = getGap(listing);
  if (!gap || listing.nextSeller === null) return '';
  return gap > 0
    ? `You are ${formatPrice(gap, listing.eCurrency)} above`
    : `You are ${formatPrice(-gap, listing.eCurrency)} below`;
};

const formatRange = (values, eCurrency) => {
  const low = Math.min(...values);
  const high = Math.max(...values);
  return low === high ? formatPrice(low, eCurrency) : `${formatPrice(low, eCurrency)} – ${formatPrice(high, eCurrency)}`;
};

const actionOptions = () => ({
  allListings: state.listings,
  // eslint-disable-next-line no-use-before-define
  onFinished: () => reload({ refreshSteam: true }),
});

// one row shows one listing, or several listings of the same item
const renderRow = (listings, { groupKey, isChild } = {}) => {
  const [first] = listings;
  const isGroup = listings.length > 1;
  const quantity = listings.reduce((sum, listing) => sum + listing.quantity, 0);
  const selectedCount = listings.filter(({ id }) => state.selected.has(id)).length;

  const toggleSelection = (event) => {
    listings.forEach(({ id }) => {
      if (event.target.checked) state.selected.add(id);
      else state.selected.delete(id);
    });
    // eslint-disable-next-line no-use-before-define
    render();
  };
  const toggleGroup = () => {
    if (state.expanded.has(groupKey)) state.expanded.delete(groupKey);
    else state.expanded.add(groupKey);
    // eslint-disable-next-line no-use-before-define
    render();
  };

  const date = new Date(Math.max(...listings.map(({ created }) => created)) * 1000);
  const isExpanded = isGroup && state.expanded.has(groupKey);
  const pending = listings.filter(({ pendingChange }) => pendingChange).length;
  const icon = first.icon
    ? el('img', { class: 'cstIcon', alt: '', src: `https://community.fastly.steamstatic.com/economy/image/${first.icon}/96fx96f` })
    : el('span', { class: 'cstIcon' });
  const name = el('a', { class: 'cstName', href: getListingURL(first) }, first.name);
  name.style.color = first.color;

  return el(
    'div', { class: `cstRow${isChild ? ' cstChild' : ''}`, 'data-listing': first.id },
    el('input', {
      type: 'checkbox',
      'aria-label': `Select ${first.name}`,
      checked: selectedCount === listings.length,
      indeterminate: selectedCount > 0 && selectedCount < listings.length,
      onChange: toggleSelection,
    }),
    icon,
    el(
      'div', { class: 'cstNameCell' },
      el('div', {}, name, quantity > 1 ? el('span', { class: 'cstCount' }, ` ×${quantity}`) : ''),
      el(
        'div', { class: 'cstMuted' },
        first.game,
        pending ? el('span', { class: 'cstWarning' }, ' · Price change waits for your confirmation') : '',
        isGroup ? button(isExpanded ? 'Hide listings' : `Show ${listings.length} listings`, toggleGroup, {
          kind: 'link', 'aria-expanded': String(isExpanded),
        }) : '',
      ),
    ),
    cell(isGroup ? 'Last listed' : 'Listed', el('span', { title: date.toLocaleString() }, date.toLocaleDateString())),
    cell(
      'You ask',
      el('strong', {}, formatRange(listings.map(({ buyerPrice }) => buyerPrice), first.eCurrency)),
      el('span', { class: 'cstMuted' }, `${formatRange(listings.map(({ sellerPrice }) => sellerPrice), first.eCurrency)} to you`),
    ),
    cell(
      'Lowest',
      el('span', {
        class: listings.some((listing) => isCheapest(listing) === false) ? 'cstBad' : getPriceKind(first),
        title: isCheapest(first) ? 'You have the lowest price' : 'Someone else is cheaper',
      }, formatPrice(first.marketLow, first.eCurrency)),
    ),
    cell('Next seller', el('span', { title: getGapText(first) }, getNextSellerText(first))),
    cell('Typical', el('span', {}, formatPrice(first.typicalPrice, first.eCurrency))),
    el(
      'div', { class: 'cstRowActions' },
      button('Price', () => openPriceDialog(listings, actionOptions()), { 'aria-label': `Change the price of ${first.name}` }),
      button('Remove', () => openRemoveDialog(listings, actionOptions()), { 'aria-label': `Remove ${first.name}` }),
    ),
  );
};

const renderRows = (visible) => {
  if (!state.grouped) return visible.map((listing) => renderRow([listing]));
  return groupListings(visible).flatMap(({ key, listings }) => {
    if (listings.length === 1) return [renderRow(listings)];
    const rows = [renderRow(listings, { groupKey: key })];
    if (state.expanded.has(key)) rows.push(...listings.map((listing) => renderRow([listing], { isChild: true })));
    return rows;
  });
};

const renderTotals = (listings) => {
  if (listings.length === 0) return '';
  const totals = getListingsTotals(listings);
  const { eCurrency } = listings[0];
  return el(
    'span', {},
    `${plural(totals.count, 'item')} · `, el('strong', {}, formatPrice(totals.listed, eCurrency)),
    ' listed · ', el('strong', {}, formatPrice(totals.received, eCurrency)), ' after fees',
  );
};

const render = () => {
  if (!panel) return;
  const { parts } = panel;
  const visible = getVisible();
  const selected = getSelected();
  const visibleSelected = visible.filter(({ id }) => state.selected.has(id)).length;

  panel.root.classList.toggle('cstCollapsed', state.showSteamList);
  document.documentElement.classList.toggle('cstHideSteamListings', !state.showSteamList && state.listings !== null);
  parts.toggle.textContent = state.showSteamList ? 'Show CS2 Trader list' : 'Show Steam\'s list';

  parts.totals.replaceChildren(renderTotals(state.listings ?? []));

  const appIDs = [...new Map((state.listings ?? []).map(({ appID, game }) => [String(appID), game])).entries()];
  const gamesKey = appIDs.join();
  if (parts.games.dataset.games !== gamesKey) {
    parts.games.dataset.games = gamesKey;
    parts.games.replaceChildren(...[['', 'All games'], ...appIDs].map(([value, text]) => el('option', { value }, text)));
    parts.games.value = state.filters.appID;
    parts.games.hidden = appIDs.length < 2;
  }

  parts.selectAll.checked = visible.length > 0 && visibleSelected === visible.length;
  parts.selectAll.indeterminate = visibleSelected > 0 && visibleSelected < visible.length;
  parts.selection.replaceChildren(selected.length
    ? el('span', {}, `${selected.length} selected: `, renderTotals(selected))
    : 'Select all');
  parts.changeSelected.disabled = selected.length === 0;
  parts.removeSelected.disabled = selected.length === 0;
  parts.removeAll.disabled = !state.listings?.length;

  let message = '';
  if (state.error) message = state.error;
  else if (state.listings === null) message = 'Loading your listings…';
  else if (state.listings.length === 0) message = 'You have no active listings.';
  else if (visible.length === 0) message = 'No listings match these filters.';
  parts.message.textContent = message;
  parts.message.hidden = !message;
  // keeps the keyboard focus on the same control of the same row
  const focused = parts.rows.contains(document.activeElement) ? document.activeElement : null;
  const focusedRow = focused?.closest('[data-listing]');
  const focusedIndex = focusedRow ? [...focusedRow.querySelectorAll('input, a, button')].indexOf(focused) : -1;
  parts.rows.replaceChildren(...renderRows(visible));
  if (focusedRow) {
    const sameRow = parts.rows.querySelector(`[data-listing="${CSS.escape(focusedRow.dataset.listing)}"]`);
    sameRow?.querySelectorAll('input, a, button')[focusedIndex]?.focus();
  }
};

const updatePrices = () => {
  if (!options.marketNextSellerLookup || !state.listings || state.loadingPrices) return;
  state.loadingPrices = true;
  loadBooks(state.listings, {
    isStopped: () => !panel?.root.isConnected,
    onLoaded: () => {
      state.listings = addBookData(state.listings);
      render();
    },
  }).finally(() => {
    state.loadingPrices = false;
  });
};

const reload = ({ refreshSteam = false } = {}) => {
  if (state.loading) return;
  state.loading = true;
  if (refreshSteam) {
    clearBooks();
    askPage('refresh', { keys: [['listings']] }).catch((error) => console.log(error));
  }
  getActiveListings().then((items) => {
    state.listings = addBookData(items.map((item) => toListing(item, state.games)));
    state.error = null;
    const ids = new Set(state.listings.map(({ id }) => id));
    state.selected.forEach((id) => {
      if (!ids.has(id)) state.selected.delete(id);
    });
  }).catch((error) => {
    console.log(error);
    // Steam's own list stays visible when ours can't be loaded
    state.error = state.listings === null ? `${error.message}. Steam's own list is below.` : error.message;
  }).finally(() => {
    state.loading = false;
    render();
    updatePrices();
  });
};

const createPanel = () => {
  const parts = {
    totals: el('span', { class: 'cstTotals' }),
    toggle: button('', () => {
      state.showSteamList = !state.showSteamList;
      render();
    }, { kind: 'link' }),
    games: select('Game', [['', 'All games']], '', (appID) => {
      state.filters.appID = appID;
      render();
    }),
    selectAll: el('input', {
      type: 'checkbox',
      id: 'cstSelectAll',
      onChange: (event) => {
        getVisible().forEach(({ id }) => {
          if (event.target.checked) state.selected.add(id);
          else state.selected.delete(id);
        });
        render();
      },
    }),
    selection: el('label', { for: 'cstSelectAll' }),
    changeSelected: button('Change price', () => openPriceDialog(getSelected(), actionOptions()), { kind: 'primary' }),
    removeSelected: button('Remove selected', () => openRemoveDialog(getSelected(), actionOptions())),
    removeAll: button('Remove all', () => openRemoveDialog(state.listings, actionOptions())),
    message: el('p', { class: 'cstMessage', role: 'status' }),
    rows: el('div', { class: 'cstRows' }),
  };
  const search = el('input', {
    class: 'cstInput',
    type: 'search',
    placeholder: 'Search your listings',
    'aria-label': 'Search your listings',
    value: state.filters.search,
    onInput: (event) => {
      state.filters.search = event.target.value;
      render();
    },
  });

  const root = el(
    'section', { id: PANEL_ID, class: 'cstPanel', 'aria-label': 'CS2 Trader listing tools' },
    el('div', { class: 'cstBar' }, parts.totals, parts.toggle),
    el(
      'div', { class: 'cstTools' },
      el(
        'div', { class: 'cstBar' },
        search,
        parts.games,
        select('Price position', [
          ['', 'Any price position'], ['cheapest', 'You are the cheapest'], ['beaten', 'Someone is cheaper'],
        ], state.filters.position, (position) => {
          state.filters.position = position;
          render();
        }),
        select('Sort', Object.entries(listingSorts).map(([key, { name }]) => [key, name]), state.sort, (sort) => {
          state.sort = sort;
          render();
        }),
        el('label', { class: 'cstOption' }, el('input', {
          type: 'checkbox',
          checked: state.grouped,
          onChange: (event) => {
            state.grouped = event.target.checked;
            render();
          },
        }), 'Group same items'),
      ),
      el(
        'div', { class: 'cstBar cstSelectionBar' },
        el('span', { class: 'cstOption' }, parts.selectAll, parts.selection),
        el('span', { class: 'cstBarActions' }, parts.changeSelected, parts.removeSelected, parts.removeAll),
      ),
      parts.message,
      parts.rows,
    ),
  );
  return { root, parts };
};

// called whenever the page changes, React can remove or redraw the section at any time
const updateActiveListings = async (storedOptions) => {
  options = storedOptions;
  const { found, games } = await askPage('markActiveListings');
  if (!found) {
    // the panel stays after the last listing is gone, until the user opens another page
    if (panel && !panel.root.isConnected) document.documentElement.classList.remove('cstHideSteamListings');
    return;
  }
  Object.assign(state.games, games);

  const [anchor] = document.querySelectorAll('[data-cst-steam-listings]');
  if (!panel) panel = createPanel();
  if (!panel.root.isConnected) {
    document.getElementById(PANEL_ID)?.remove();
    anchor.before(panel.root);
    render();
  }
  if (state.loadedFor !== window.location.pathname) {
    state.loadedFor = window.location.pathname;
    reload();
  }
};

const removeActiveListings = () => {
  panel?.root.remove();
  state.loadedFor = null;
  document.documentElement.classList.remove('cstHideSteamListings');
};

export { updateActiveListings, removeActiveListings };
