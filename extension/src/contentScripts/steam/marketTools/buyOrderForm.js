import {
  getBillingInfo, getBuyOrderTax, getFees, placeBuyOrder,
} from 'utils/marketTools/marketAPI';
import {
  getPriceStep, getSellerPrice, parsePrice, toInt,
} from 'utils/marketTools/marketMath';
import {
  button, el, formatPrice, openDialog, plural,
} from 'utils/marketTools/marketUI';

const AGREEMENT_URL = 'https://store.steampowered.com/subscriber_agreement/';

const openConfirmation = (order, { eCurrency, onPlaced }) => {
  const dialog = openDialog('Place this buy order?');
  const total = order.price * order.quantity + order.tax;
  const agree = el('input', { type: 'checkbox' });
  const status = el('p', { role: 'status' });
  const cancel = button('Cancel', dialog.close);

  const place = button('Place order', () => {
    place.disabled = true;
    cancel.disabled = true;
    agree.disabled = true;
    dialog.setLocked(true);
    status.className = 'cstMuted';
    status.textContent = 'Sending the order to Steam…';
    placeBuyOrder(order, (onPhone) => {
      status.textContent = onPhone ? 'Confirm the order in the Steam mobile app.' : 'Confirm the order with the email from Steam.';
    }).then(() => {
      status.className = 'cstGood';
      status.textContent = 'The order is placed.';
      onPlaced();
    }).catch((error) => {
      status.className = 'cstBad';
      status.textContent = error.message;
    }).finally(() => {
      dialog.setLocked(false);
      dialog.footer.replaceChildren(button('Close', dialog.close, { kind: 'primary' }));
    });
  }, { kind: 'primary', disabled: true });
  agree.addEventListener('change', () => {
    place.disabled = !agree.checked;
  });

  dialog.body.append(
    el('p', {}, el('strong', {}, order.hash)),
    el('p', {}, `${plural(order.quantity, 'item')} at ${formatPrice(order.price, eCurrency)} each`),
    order.tax ? el('p', { class: 'cstMuted' }, `Includes ${formatPrice(order.tax, eCurrency)} tax`) : '',
    el('p', {}, 'Total: ', el('strong', {}, formatPrice(total, eCurrency))),
    el('p', { class: 'cstMuted' }, 'Steam takes the money from your wallet when someone sells to your order.'),
    el(
      'label', { class: 'cstOption' }, agree, 'I agree to the ',
      el('a', { href: AGREEMENT_URL, target: '_blank', rel: 'noopener noreferrer' }, 'Steam Subscriber Agreement'),
    ),
    status,
  );
  dialog.footer.append(cancel, place);
};

// stays the same element while the page's prices change, so nothing the user types gets lost
const createBuyOrderForm = (getItem) => {
  const price = el('input', {
    class: 'cstInput cstPriceInput', type: 'text', inputmode: 'decimal', placeholder: '0.00', 'aria-label': 'Price for each item',
  });
  const quantity = el('input', {
    class: 'cstInput cstQuantityInput', type: 'number', min: 1, step: 1, value: '1', 'aria-label': 'Number of items',
  });
  const message = el('span', { class: 'cstMuted', role: 'status' });
  const useHighest = button('Use highest price', () => {});
  const review = button('Review order', () => {}, { kind: 'primary' });

  const read = () => ({ price: parsePrice(price.value) ?? 0, quantity: toInt(quantity.value) });
  const showTotal = () => {
    const values = read();
    message.className = 'cstMuted';
    message.textContent = values.price && values.quantity > 0
      ? `Total ${formatPrice(values.price * values.quantity, getItem().eCurrency)}` : '';
  };
  const showError = (error) => {
    message.className = 'cstBad';
    message.textContent = error.message ?? error;
  };
  price.addEventListener('input', showTotal);
  quantity.addEventListener('input', showTotal);

  useHighest.addEventListener('click', () => {
    getBillingInfo().then(({ wallet_info: wallet }) => {
      const { topBuyOrder, lowestListing } = getItem();
      const { increment } = getPriceStep(wallet);
      const highest = (topBuyOrder ?? 0) + increment;
      // an order at the lowest listing price would simply buy that listing
      price.value = (Math.min(highest, lowestListing ?? highest) / 100).toFixed(2);
      showTotal();
    }).catch(showError);
  });

  review.addEventListener('click', async () => {
    const values = read();
    const item = getItem();
    if (!values.price) {
      showError('Type a price first');
      price.focus();
      return;
    }
    if (values.quantity < 1) {
      showError('Type how many you want');
      quantity.focus();
      return;
    }
    review.disabled = true;
    try {
      const billing = await getBillingInfo();
      const wallet = billing.wallet_info;
      if (!wallet) throw new Error('Steam did not send your wallet details');
      if (toInt(wallet.wallet_currency) !== item.eCurrency) throw new Error('This item is not priced in your wallet currency');
      const fees = await getFees(item.appID, item.eCurrency);
      if (!getSellerPrice(values.price, fees, wallet)) throw new Error('The price is below the minimum that Steam allows');
      showTotal();
      openConfirmation({
        appID: item.appID,
        hash: item.hash,
        ...values,
        tax: getBuyOrderTax(values.price, values.quantity, fees, billing),
        billing,
      }, {
        eCurrency: item.eCurrency,
        onPlaced: () => {
          message.className = 'cstGood';
          message.textContent = 'Order placed. Reload the page to see it in Steam\'s list.';
        },
      });
    } catch (error) {
      showError(error);
    } finally {
      review.disabled = false;
    }
  });

  return el(
    'div', { class: 'cstBar' },
    el('label', { class: 'cstOption' }, 'Price each ', price),
    useHighest,
    el('label', { class: 'cstOption' }, 'How many ', quantity),
    review,
    message,
  );
};

export default createBuyOrderForm;
