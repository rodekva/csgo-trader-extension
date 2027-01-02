import { injectScriptAsFile } from 'utils/injection';

const LOAD_TIMEOUT_MS = 10000;
const RESPONSE_TIMEOUT_MS = 5000;

let bridgeLoaded = null;
let lastRequestID = 0;

const loadBridge = () => {
  if (bridgeLoaded === null) {
    bridgeLoaded = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        bridgeLoaded = null;
        reject(new Error('The market bridge did not load'));
      }, LOAD_TIMEOUT_MS);
      document.addEventListener('csgoTraderMarketBridgeReady', () => {
        clearTimeout(timeout);
        resolve();
      }, { once: true });
      injectScriptAsFile('MarketBridge', 'marketBridgeScript');
    });
  }
  return bridgeLoaded;
};

// asks the script in the page context for data that only exists in Steam's React state
const askPage = (type, params) => loadBridge().then(() => new Promise((resolve, reject) => {
  lastRequestID += 1;
  const id = lastRequestID;
  let timeout;

  const onResponse = ({ detail }) => {
    const response = JSON.parse(detail);
    if (response.id !== id) return;
    clearTimeout(timeout);
    document.removeEventListener('csgoTraderMarketResponse', onResponse);
    if (response.error) reject(new Error(response.error));
    else resolve(response.data);
  };

  timeout = setTimeout(() => {
    document.removeEventListener('csgoTraderMarketResponse', onResponse);
    reject(new Error(`No answer to ${type}`));
  }, RESPONSE_TIMEOUT_MS);
  document.addEventListener('csgoTraderMarketResponse', onResponse);
  document.dispatchEvent(new CustomEvent('csgoTraderMarketRequest', {
    detail: JSON.stringify({ id, type, params }),
  }));
}));

export default askPage;
