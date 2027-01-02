// the dialogs that change or remove the user's own listings
// nothing is sent to Steam before the user confirms the exact list of changes
import {
  changeListingPrice, getBillingInfo, getFees, removeActiveListing, runSlowly,
} from 'utils/marketTools/marketAPI';
import {
  getListingsTotals, parsePrice, planPriceChanges, toInt,
} from 'utils/marketTools/marketMath';
import { addBookData, loadBooks } from 'utils/marketTools/orderBooks';
import {
  button, el, formatPrice, openDialog, plural,
} from 'utils/marketTools/marketUI';

const ACTION_DELAY_MS = 1500;

const skipReasons = {
  cooldown: 'Changed too recently',
  noOtherSeller: 'No other sellers',
  notLoaded: 'Current price not available',
  alreadyCheapest: 'Already the cheapest',
  noFees: 'Fees not available',
  tooLow: 'Too low for Steam',
  samePrice: 'No change',
};

const toListing = ({
  listing, description, market_low, recent_price,
}, games = {}) => {
  const sellerPrice = toInt(listing.original_price_per_unit ?? listing.price);
  const fee = listing.steam_fee_per_unit !== undefined
    ? toInt(listing.steam_fee_per_unit) + toInt(listing.publisher_fee_per_unit)
    : toInt(listing.fee);
  return {
    id: listing.listingid,
    appID: description.appid,
    hash: description.market_hash_name,
    name: description.market_name || description.name || description.market_hash_name,
    color: /^[0-9a-f]{6}$/i.test(description.name_color ?? '') ? `#${description.name_color}` : '',
    icon: description.icon_url,
    groupID: description.market_bucket_group_id,
    game: games[description.appid] ?? `App ${description.appid}`,
    quantity: toInt(listing.asset?.amount, 1) || 1,
    created: toInt(listing.time_created),
    sellerPrice,
    buyerPrice: sellerPrice + fee,
    currencyID: listing.currencyid,
    eCurrency: toInt(listing.currencyid) - 2000,
    marketLow: toInt(market_low) || null,
    typicalPrice: toInt(recent_price) || null,
    canRepriceAt: toInt(listing.time_can_reprice),
    pendingChange: !!listing.has_pending_price_change,
  };
};

const getListingURL = ({ appID, groupID, hash }) => (
  `https://steamcommunity.com/market/listings/${appID}/${encodeURIComponent(groupID || hash)}`
);

// runs the confirmed actions inside the dialog and shows the result of each one
const runInDialog = (dialog, items, action, { doneText, onFinished }) => {
  const rows = new Map();
  let stopped = false;
  let done = 0;
  let failed = 0;

  const progress = el('p', { class: 'cstProgress', role: 'status' });
  const list = el('ul', { class: 'cstResults' }, items.map((item) => {
    const status = el('span', { class: 'cstMuted' }, 'Waiting');
    rows.set(item, status);
    return el('li', {}, el('span', { class: 'cstResultName' }, (item.listing ?? item).name), status);
  }));
  const setStatus = (item, text, kind) => {
    const status = rows.get(item);
    status.textContent = text;
    status.className = `cst${kind}`;
  };
  const showProgress = () => {
    progress.textContent = `${done + failed} of ${items.length}`;
  };

  const stop = button('Stop', () => {
    stopped = true;
    stop.disabled = true;
    stop.textContent = 'Stopping…';
  });
  dialog.setLocked(true);
  dialog.body.replaceChildren(progress, list);
  dialog.footer.replaceChildren(stop);
  showProgress();

  return runSlowly(items, action, {
    delay: ACTION_DELAY_MS,
    isStopped: () => stopped,
    onStart: (item) => setStatus(item, 'Working…', 'Muted'),
    onDone: (item, result) => {
      done += 1;
      setStatus(item, doneText(item, result), 'Good');
      showProgress();
    },
    onError: (item, error) => {
      failed += 1;
      setStatus(item, error.message, 'Bad');
      showProgress();
    },
  }).then(({ finished, error }) => {
    const left = items.length - done - failed;
    progress.textContent = [
      `${done} done`,
      failed ? `${failed} failed` : '',
      left ? `${left} not started` : '',
      !finished && error ? error.message : '',
    ].filter(Boolean).join(' · ');
    rows.forEach((status) => {
      if (status.textContent === 'Waiting') status.textContent = 'Not started';
    });
    dialog.setLocked(false);
    dialog.footer.replaceChildren(button('Close', dialog.close, { kind: 'primary' }));
    dialog.footer.firstChild.focus();
    onFinished();
  });
};

const openRemoveDialog = (listings, { onFinished }) => {
  const { count, listed } = getListingsTotals(listings);
  const dialog = openDialog(`Remove ${plural(listings.length, 'listing')}?`);
  dialog.body.append(
    el('p', {}, `${plural(count, 'item')} listed for ${formatPrice(listed, listings[0].eCurrency)} in total will go back to your inventory.`),
    el('ul', { class: 'cstResults' }, listings.map((listing) => el(
      'li', {},
      el('span', { class: 'cstResultName' }, listing.name),
      el('span', {}, formatPrice(listing.buyerPrice, listing.eCurrency)),
    ))),
  );
  dialog.footer.append(
    button('Cancel', dialog.close),
    button(`Remove ${listings.length}`, () => {
      runInDialog(dialog, listings, removeActiveListing, { doneText: () => 'Removed', onFinished });
    }, { kind: 'danger' }),
  );
};

const openPriceDialog = (originalListings, { allListings, onFinished }) => {
  const dialog = openDialog(`Change the price of ${plural(originalListings.length, 'listing')}`);
  const { eCurrency } = originalListings[0];
  let listings = addBookData(originalListings, allListings);
  let mode = 'undercut';
  let booksLoaded = false;
  let info = null;

  const price = el('input', {
    class: 'cstInput', type: 'text', inputmode: 'decimal', placeholder: '0.00', 'aria-label': 'New price the buyer pays',
  });
  const keepCheapest = el('input', { type: 'checkbox', checked: true });
  const status = el('p', { class: 'cstMuted', role: 'status' }, 'Checking current prices…');
  const preview = el('div', { class: 'cstPreview' });
  const confirm = button('Change prices', () => {}, { kind: 'primary', disabled: true });

  const getPlan = () => planPriceChanges(listings, {
    mode,
    price: parsePrice(price.value) ?? 0,
    keepCheapest: keepCheapest.checked,
    fees: info.fees,
    wallet: info.wallet,
    now: Date.now() / 1000,
  });

  const showPreview = () => {
    keepCheapest.disabled = mode === 'set';
    if (!info || (mode !== 'set' && !booksLoaded)) {
      confirm.disabled = true;
      return;
    }
    if (mode === 'set' && parsePrice(price.value) === null) {
      status.textContent = 'Type the price the buyer pays.';
      preview.replaceChildren();
      confirm.textContent = 'Change prices';
      confirm.disabled = true;
      return;
    }
    const plan = getPlan();
    const changes = plan.filter((entry) => !entry.skip);
    const hasLowered = changes.some((entry) => entry.sellerPrice < entry.listing.sellerPrice);
    const belowBuyOrder = changes.filter((entry) => entry.belowBuyOrder).length;

    status.textContent = [
      `${plural(changes.length, 'price')} will change.`,
      hasLowered && info.confirmsOnPhone ? 'Steam asks you to confirm lowered prices in the mobile app.' : '',
      hasLowered && !info.confirmsOnPhone ? 'Steam may ask you to confirm lowered prices.' : '',
    ].filter(Boolean).join(' ');

    preview.replaceChildren(
      belowBuyOrder ? el(
        'p', { class: 'cstWarning' },
        `${plural(belowBuyOrder, 'new price is', 'new prices are')} at or below the highest buy order, so the item can sell right away.`,
      ) : '',
      el(
        'table', { class: 'cstTable' },
        el('thead', {}, el('tr', {}, ['Item', 'Now', 'New price', 'You receive'].map((text) => el('th', {}, text)))),
        el('tbody', {}, plan.map((entry) => el(
          'tr', { class: entry.skip ? 'cstSkipped' : '' },
          el('td', {}, entry.listing.name),
          el('td', {}, formatPrice(entry.listing.buyerPrice, eCurrency)),
          entry.skip
            ? el('td', { colspan: 2 }, skipReasons[entry.skip])
            : [
              el(
                'td', { class: entry.belowBuyOrder ? 'cstBad' : '' },
                `${entry.buyerPrice < entry.listing.buyerPrice ? '▼' : '▲'} ${formatPrice(entry.buyerPrice, eCurrency)}`,
              ),
              el('td', {}, formatPrice(entry.sellerPrice, eCurrency)),
            ],
        ))),
      ),
    );
    confirm.textContent = changes.length ? `Change ${plural(changes.length, 'price')}` : 'Nothing to change';
    confirm.disabled = changes.length === 0;
  };

  const modeOption = (value, text, extra) => el(
    'label', { class: 'cstOption' },
    el('input', {
      type: 'radio',
      name: 'cstPriceMode',
      checked: mode === value,
      onChange: () => {
        mode = value;
        showPreview();
        if (value === 'set') price.focus();
      },
    }),
    text, extra,
  );

  const setOption = modeOption('set', 'Set the price to ', price);
  const undercutText = el('span', {}, 'Go just below the cheapest other seller');
  price.addEventListener('focus', () => {
    setOption.querySelector('input[type="radio"]').checked = true;
    mode = 'set';
    showPreview();
  });
  price.addEventListener('input', showPreview);
  keepCheapest.addEventListener('change', showPreview);

  confirm.addEventListener('click', () => {
    const changes = getPlan().filter((entry) => !entry.skip);
    if (changes.length === 0) return;
    runInDialog(dialog, changes, ({ listing, sellerPrice }) => changeListingPrice(listing, sellerPrice), {
      doneText: ({ buyerPrice }, { needsConfirmation, onPhone }) => {
        if (!needsConfirmation) return `Now ${formatPrice(buyerPrice, eCurrency)}`;
        return onPhone ? 'Confirm in the Steam app' : 'Confirm with the email from Steam';
      },
      onFinished,
    });
  });

  dialog.body.append(
    el(
      'fieldset', { class: 'cstOptions' },
      el('legend', { class: 'cstMuted' }, 'Prices are what the buyer pays'),
      modeOption('undercut', undercutText),
      modeOption('match', 'Match the cheapest other seller'),
      setOption,
      el('label', { class: 'cstOption' }, keepCheapest, 'Leave listings alone that are already the cheapest'),
    ),
    status, preview,
  );
  dialog.footer.append(button('Cancel', dialog.close), confirm);

  const loadFees = async () => {
    const billing = await getBillingInfo();
    const appIDs = [...new Set(originalListings.map(({ appID }) => appID))];
    const fees = {};
    await Promise.all(appIDs.map((appID) => getFees(appID, eCurrency).then((appFees) => {
      fees[appID] = appFees;
    })));
    info = { fees, wallet: billing.wallet_info, confirmsOnPhone: billing.confirmation_type === 2 };
    const step = toInt(info.wallet?.wallet_currency_increment, 1) || 1;
    undercutText.textContent = `Go ${formatPrice(step, eCurrency)} below the cheapest other seller`;
    showPreview();
  };

  loadFees().then(() => loadBooks(originalListings, {
    force: true,
    isStopped: () => !dialog.isOpen,
    onLoaded: (item) => {
      status.textContent = `Checking current prices… ${item.hash}`;
    },
  })).then(({ error }) => {
    listings = addBookData(originalListings, allListings);
    booksLoaded = true;
    showPreview();
    if (error) status.textContent = error.message;
  }).catch((error) => {
    status.textContent = error.message;
    status.className = 'cstBad';
  });
};

export {
  toListing, getListingURL, openPriceDialog, openRemoveDialog,
};
