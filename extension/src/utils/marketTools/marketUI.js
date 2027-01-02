import { steamCurrencyCodes } from 'utils/static/pricing';

// text is always set as text, item names from Steam are never used as HTML
const el = (tag, attributes = {}, ...children) => {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== undefined && value !== null && value !== false) {
      if (name === 'class') element.className = value;
      else if (name.startsWith('on')) element.addEventListener(name.slice(2).toLowerCase(), value);
      else if (name === 'value' || name === 'checked' || name === 'disabled' || name === 'open' || name === 'indeterminate') {
        element[name] = value;
      } else element.setAttribute(name, value);
    }
  }
  children.flat().forEach((child) => {
    if (child !== null && child !== undefined && child !== false) element.append(child);
  });
  return element;
};

const formatters = {};
const formatPrice = (amount, eCurrency) => {
  if (amount === null || amount === undefined) return '–';
  const currency = steamCurrencyCodes[eCurrency];
  if (!currency) return (amount / 100).toFixed(2);
  if (!formatters[currency]) {
    const hasDecimals = !['JPY', 'KRW', 'VND', 'IDR', 'CLP', 'COP', 'CRC', 'UYU'].includes(currency);
    formatters[currency] = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: hasDecimals ? 2 : 0,
      maximumFractionDigits: 2,
    });
  }
  return formatters[currency].format(amount / 100);
};

const formatCount = (count) => new Intl.NumberFormat().format(count);
const plural = (count, one, many = `${one}s`) => `${formatCount(count)} ${count === 1 ? one : many}`;

const button = (text, onClick, { kind = 'plain', ...attributes } = {}) => el('button', {
  type: 'button', class: `cstButton cstButton-${kind}`, onClick, ...attributes,
}, text);

const select = (label, options, value, onChange) => el(
  'select', { class: 'cstInput', 'aria-label': label, onChange: (event) => onChange(event.target.value) },
  options.map(([key, text]) => {
    const option = el('option', { value: key }, text);
    option.selected = key === value;
    return option;
  }),
);

const openDialog = (title) => {
  const previousFocus = document.activeElement;
  let locked = false;
  const body = el('div', { class: 'cstDialogBody' });
  const footer = el('div', { class: 'cstDialogFooter' });
  const box = el(
    'div', {
      class: 'cstDialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1',
    },
    el('h2', { class: 'cstDialogTitle' }, title), body, footer,
  );
  const overlay = el('div', { class: 'cstOverlay' }, box);

  const dialog = {
    body,
    footer,
    isOpen: true,
    // a locked dialog can only be closed by the code that opened it
    setLocked: (value) => { locked = value; },
    close: () => {
      if (!dialog.isOpen) return;
      dialog.isOpen = false;
      // eslint-disable-next-line no-use-before-define
      document.removeEventListener('keydown', onKeyDown, true);
      overlay.remove();
      previousFocus?.focus?.();
    },
  };

  const onKeyDown = (event) => {
    if (event.key === 'Escape' && !locked) {
      event.stopPropagation();
      dialog.close();
    } else if (event.key === 'Tab') {
      const focusable = [...box.querySelectorAll('button, input, select, a[href]')].filter((element) => !element.disabled);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === box)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay && !locked) dialog.close();
  });
  document.addEventListener('keydown', onKeyDown, true);
  document.body.append(overlay);
  box.focus();
  return dialog;
};

export {
  el, formatPrice, formatCount, plural, button, select, openDialog,
};
