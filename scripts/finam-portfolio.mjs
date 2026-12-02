// Разбор исполнений Finam по бумагам (акции, облигации, фонды) для раздела «Портфель».
// Чистые функции без сети: используются sync-агентом и тестами.
import { toMoscow, executionId } from './finam-pair.mjs';

const ISIN = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
const BOARD_FUTURES = /@(RTSX|RFUD)$/i;

/** Бумага, а не фьючерс: всё, что не на срочном рынке. */
export function isPortfolioExecution(raw) {
  const symbol = String(raw?.symbol || '');
  if (!symbol) return false;
  if (BOARD_FUTURES.test(symbol)) return false;
  return true;
}

/** SBER@MISX → SBER, RU000A10CDZ5@MISX → RU000A10CDZ5 */
export function assetSymbol(raw) {
  return String(raw || '').split('@')[0].trim().toUpperCase();
}

/** Облигация — по ISIN; остальное считаем акцией. */
export function assetType(symbol) {
  return ISIN.test(String(symbol || '').toUpperCase()) ? 'bond' : 'stock';
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const commissionOf = (trade) => {
  const raw = trade.commission;
  const value = raw?.value?.value ?? raw?.value ?? raw?.amount ?? raw;
  return num(value);
};

/**
 * Исполнения бумаг → операции портфеля и справочник активов.
 * Дата — московская, цена и количество — в рублях и штуках, как отдаёт Finam.
 */
export function buildPortfolio(rawTrades, accountId = '') {
  const operations = [];
  const assets = new Map();
  const skipped = [];

  for (const t of rawTrades || []) {
    if (!isPortfolioExecution(t)) continue;
    const symbol = assetSymbol(t.symbol);
    const qty = num(t.size?.value ?? t.size);
    const price = num(t.price?.value ?? t.price);
    const side = String(t.side || '');
    const date = toMoscow(t.timestamp);
    if (!symbol || !(qty > 0) || !(price > 0) || !date) { skipped.push(String(t.symbol || t.trade_id)); continue; }
    const type = side.includes('BUY') ? 'buy' : side.includes('SELL') ? 'sell' : null;
    if (!type) { skipped.push(String(t.symbol || t.trade_id)); continue; }

    const execId = executionId(t);
    operations.push({
      external_id: `finam:${accountId}:${execId}`,
      symbol,
      type,
      date: date.slice(0, 10),
      qty,
      price,
      amount: Math.round(qty * price * 100) / 100,
      fees: Math.round(commissionOf(t) * 100) / 100,
      currency: 'RUB',
      note: `Импорт Finam, сделка ${execId}`,
    });

    const prev = assets.get(symbol);
    const assetTypeValue = assetType(symbol);
    if (!prev) {
      assets.set(symbol, {
        symbol,
        name: symbol,
        type: assetTypeValue,
        currency: 'RUB',
        sector: assetTypeValue === 'bond' ? 'Облигации' : '',
        issuer: '',
        face_value: null,
        coupon_rate: null,
        maturity_date: null,
        current_price: price,
        price_date: date.slice(0, 10),
      });
    } else if (date.slice(0, 10) >= (prev.price_date || '')) {
      prev.current_price = price;
      prev.price_date = date.slice(0, 10);
    }
  }

  operations.sort((a, b) => a.date.localeCompare(b.date) || a.external_id.localeCompare(b.external_id));
  return {
    operations,
    assets: [...assets.values()].sort((a, b) => a.symbol.localeCompare(b.symbol)),
    skipped,
  };
}

/** Сколько бумаг осталось на руках по операциям импорта (шорт — отрицательное количество). */
export function portfolioPositions(operations) {
  const map = new Map();
  for (const op of operations) {
    if (op.type !== 'buy' && op.type !== 'sell') continue;
    const cur = map.get(op.symbol) || { symbol: op.symbol, qty: 0, cost: 0 };
    const fees = num(op.fees);
    if (op.type === 'buy') {
      if (cur.qty < 0) {
        const cover = Math.min(op.qty, -cur.qty);
        const avg = cur.cost / Math.abs(cur.qty);
        cur.cost = Math.max(0, cur.cost - avg * cover);
        cur.qty += cover;
        const rest = op.qty - cover;
        if (rest > 0) { cur.cost += rest * op.price + fees; cur.qty += rest; }
      } else {
        cur.cost += op.qty * op.price + fees;
        cur.qty += op.qty;
      }
    } else if (cur.qty > 0) {
      const closeQty = Math.min(op.qty, cur.qty);
      const avg = cur.cost / cur.qty;
      cur.cost = Math.max(0, cur.cost - avg * closeQty);
      cur.qty -= closeQty;
      const rest = op.qty - closeQty;
      if (rest > 0) { cur.cost += rest * op.price; cur.qty -= rest; }
    } else {
      cur.cost += op.qty * op.price;
      cur.qty -= op.qty;
    }
    map.set(op.symbol, cur);
  }
  return [...map.values()].filter((p) => Math.abs(p.qty) > 0.0001);
}
