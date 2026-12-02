// Расчёты инвестиционного портфеля. Чистые функции, без DOM и сети.

export const ASSET_TYPES = {
  stock: 'Акции',
  bond: 'Облигации',
  fund: 'Фонды',
  currency: 'Валюта',
  other: 'Другое',
};

export const OP_TYPES = {
  buy: 'Покупка',
  sell: 'Продажа',
  dividend: 'Дивиденды',
  coupon: 'Купоны',
  fee: 'Комиссия',
  tax: 'Налог',
  amortization: 'Амортизация',
  other: 'Другое',
};

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

function parseDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  const s = String(value).trim().replace(' ', 'T');
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

const dayKey = (value) => {
  const d = parseDate(value);
  if (!d) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const monthKey = (value) => (dayKey(value) || '').slice(0, 7);

/** XIRR по денежным потокам [{date, amount}], где вложения отрицательные. */
export function xirr(flows) {
  const valid = flows
    .map((f) => ({ date: parseDate(f.date), amount: num(f.amount) }))
    .filter((f) => f.date && f.amount !== 0)
    .sort((a, b) => a.date - b.date);
  if (valid.length < 2) return null;
  const first = valid[0].date;
  const npv = (rate) => {
    if (rate <= -0.999999) return Number.POSITIVE_INFINITY;
    return valid.reduce((s, f) => {
      const years = (f.date - first) / (365 * 864e5);
      return s + f.amount / (1 + rate) ** years;
    }, 0);
  };
  let lo = -0.9999;
  let hi = 10;
  let flo = npv(lo);
  let fhi = npv(hi);
  if (Number.isNaN(flo) || Number.isNaN(fhi) || flo * fhi > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fm = npv(mid);
    if (Math.abs(fm) < 1e-7) return mid;
    if (flo * fm <= 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
  }
  return (lo + hi) / 2;
}

/**
 * Считает портфель по операциям.
 * @param {{account:object, cashflows:Array, assets:Array, operations:Array, futuresNet?:number, today?:Date}} input
 * futuresNet — реализованный результат фьючерсных сделок того же счёта: он тоже лежит в свободных деньгах.
 */
export function computePortfolio({ account, cashflows = [], assets = [], operations = [], futuresNet = 0, today = new Date() }) {
  const assetMap = new Map(assets.map((a) => [Number(a.id), a]));
  const positions = new Map();
  let cash = num(account?.initial_balance) + num(futuresNet);
  for (const c of cashflows) cash += num(c.amount);

  let realized = 0;
  let income = 0;
  let fees = 0;
  let taxes = 0;
  let investedOps = 0;
  let soldProceeds = 0;

  const sorted = [...operations].sort((a, b) => String(a.date).localeCompare(String(b.date)) || Number(a.id) - Number(b.id));
  const incomeByMonth = new Map();
  const opsByAsset = new Map();

  function state(assetId) {
    if (!positions.has(assetId)) {
      positions.set(assetId, { qty: 0, cost: 0, realized: 0, income: 0, fees: 0, taxes: 0, buys: 0, sells: 0 });
    }
    return positions.get(assetId);
  }

  for (const op of sorted) {
    const type = String(op.type || 'other');
    const qty = Math.max(0, num(op.qty));
    const price = Math.max(0, num(op.price));
    const amount = num(op.amount);
    const fee = num(op.fees);
    const assetId = Number(op.asset_id) || null;
    const st = assetId ? state(assetId) : null;

    if (type === 'buy') {
      const gross = qty * price;
      const total = gross + fee;
      cash -= total;
      if (st) {
        st.buys++;
        st.fees += fee;
        if (st.qty < 0) {
          // Покрытие шорта, остаток — новая длинная позиция.
          const cover = Math.min(qty, -st.qty);
          const feeShare = qty ? fee * (cover / qty) : 0;
          const openPrice = st.cost / Math.abs(st.qty);
          st.realized += (openPrice - price) * cover - feeShare;
          st.cost = Math.max(0, st.cost - openPrice * cover);
          st.qty += cover;
          const rest = qty - cover;
          if (rest > 0) {
            st.cost += rest * price + (fee - feeShare);
            st.qty += rest;
          }
        } else {
          st.cost += total;
          st.qty += qty;
        }
      }
      investedOps += total;
    } else if (type === 'sell') {
      const gross = qty * price;
      const proceeds = gross - fee;
      cash += proceeds;
      soldProceeds += proceeds;
      if (st) {
        st.sells++;
        st.fees += fee;
        if (st.qty > 0) {
          // Закрытие длинной позиции, остаток — новый шорт.
          const closeQty = Math.min(qty, st.qty);
          const feeShare = qty ? fee * (closeQty / qty) : 0;
          const openPrice = st.cost / st.qty;
          st.realized += (price - openPrice) * closeQty - feeShare;
          st.cost = Math.max(0, st.cost - openPrice * closeQty);
          st.qty -= closeQty;
          const rest = qty - closeQty;
          if (rest > 0) {
            st.cost += rest * price;
            st.qty -= rest;
          }
        } else {
          st.cost += qty * price;
          st.qty -= qty;
        }
      }
    } else if (type === 'dividend' || type === 'coupon') {
      cash += amount;
      income += amount;
      if (st) st.income += amount;
      const key = monthKey(op.date);
      if (key) {
        const cur = incomeByMonth.get(key) || { month: key, dividend: 0, coupon: 0, total: 0 };
        if (type === 'dividend') cur.dividend += amount; else cur.coupon += amount;
        cur.total += amount;
        incomeByMonth.set(key, cur);
      }
    } else if (type === 'fee') {
      cash -= amount;
      fees += amount;
      if (st) st.fees += amount;
    } else if (type === 'tax') {
      cash -= amount;
      taxes += amount;
      if (st) st.taxes += amount;
    } else if (type === 'amortization') {
      cash += amount;
      if (st && st.qty > 0) {
        const avg = st.cost / st.qty;
        const part = Math.min(qty, st.qty);
        st.cost = Math.max(0, st.cost - avg * part);
        st.qty -= part;
      }
    } else if (type === 'other') {
      cash += amount;
    }

    if (assetId) {
      const cur = opsByAsset.get(assetId) || { count: 0, income: 0, fees: 0 };
      cur.count++;
      if (type === 'dividend' || type === 'coupon') cur.income += amount;
      if (fee) cur.fees += fee;
      if (type === 'fee' || type === 'tax') cur.fees += amount;
      opsByAsset.set(assetId, cur);
    }
  }

  const rows = [];
  for (const [assetId, st] of positions) {
    const asset = assetMap.get(assetId);
    if (!asset) continue;
    const currentPrice = num(asset.current_price);
    const absQty = Math.abs(st.qty);
    const avg = absQty > 0 ? st.cost / absQty : 0;
    const price = currentPrice > 0 ? currentPrice : avg;
    const marketValue = st.qty * price;
    // Для шорта прибыль — когда цена ниже цены входа.
    const unrealized = absQty * (st.qty >= 0 ? price - avg : avg - price);
    if (st.qty !== 0 || st.realized !== 0 || st.income !== 0) {
      rows.push({
        asset,
        symbol: asset.symbol,
        name: asset.name,
        type: asset.type,
        sector: asset.sector || 'Другое',
        issuer: asset.issuer || asset.name || asset.symbol,
        qty: st.qty,
        avg,
        price,
        marketValue,
        cost: st.cost,
        unrealized,
        realized: st.realized,
        income: st.income,
        fees: st.fees,
        taxes: st.taxes,
        priceMissing: currentPrice <= 0,
        weight: 0,
      });
    }
  }

  realized = [...positions.values()].reduce((s, st) => s + st.realized, 0);

  const marketValue = rows.reduce((s, r) => s + r.marketValue, 0);
  const totalValue = cash + marketValue;
  const netInvested = num(account?.initial_balance) + cashflows.reduce((s, c) => s + num(c.amount), 0);
  const profit = totalValue - netInvested;
  const returnPct = netInvested > 0 ? profit / netInvested : null;
  for (const r of rows) r.weight = totalValue > 0 ? r.marketValue / totalValue : 0;

  const allocation = (key) => {
    const map = new Map();
    for (const r of rows) {
      const k = typeof key === 'function' ? key(r) : r[key];
      const cur = map.get(k) || { key: k, value: 0, count: 0 };
      cur.value += r.marketValue;
      cur.count++;
      map.set(k, cur);
    }
    const total = [...map.values()].reduce((s, x) => s + x.value, 0) || 1;
    return [...map.values()]
      .filter((x) => x.value !== 0)
      .map((x) => ({ ...x, pct: x.value / total }))
      .sort((a, b) => b.value - a.value);
  };

  const flows = [];
  // Старт — самая ранняя из известных дат: счёт могли создать позже, чем завели историю.
  const created = parseDate(account?.created_at);
  const dates = [
    ...cashflows.map((c) => parseDate(c.date)),
    ...sorted.map((o) => parseDate(o.date)),
  ].filter(Boolean).sort((a, b) => a - b);
  const firstKnown = dates[0] || null;
  const start = created && firstKnown ? new Date(Math.min(created.getTime(), firstKnown.getTime())) : (created || firstKnown || today);
  const initial = num(account?.initial_balance);
  if (initial) flows.push({ date: start, amount: -initial });
  for (const c of cashflows) {
    if (num(c.amount) !== 0) flows.push({ date: c.date, amount: -num(c.amount) });
  }
  flows.push({ date: today, amount: totalValue });
  const rate = xirr(flows);

  const incomeRows = [...incomeByMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
  return {
    cash,
    marketValue,
    totalValue,
    netInvested,
    futuresNet: num(futuresNet),
    profit,
    returnPct,
    xirr: rate,
    realized,
    unrealized: rows.reduce((s, r) => s + r.unrealized, 0),
    income,
    fees: fees + sorted.reduce((s, o) => s + (String(o.type) === 'buy' || String(o.type) === 'sell' ? num(o.fees) : 0), 0),
    taxes,
    positions: rows.sort((a, b) => b.marketValue - a.marketValue),
    allocationByType: allocation('type'),
    allocationBySector: allocation((r) => r.sector),
    incomeByMonth: incomeRows,
    flows,
  };
}

export function portfolioMonthKey(value) { return monthKey(value); }
export function portfolioDayKey(value) { return dayKey(value); }
