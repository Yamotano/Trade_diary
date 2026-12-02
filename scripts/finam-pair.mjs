// Преобразование исполнений Finam в закрытые сделки дневника.
// Чистые функции без сети: используются sync-агентом и тестами.

const BASE_MAP = {
  CR: 'CNY',
  RI: 'RTS',
  MX: 'MIX',
  MM: 'MXI',
  MA: 'MMI',
  GD: 'GOLD',
  SV: 'SILV',
  PT: 'PLT',
  GZ: 'GAZR',
  SR: 'SBRF',
  LK: 'LKOH',
  RN: 'ROSN',
  VB: 'VTBR',
  BR: 'BR',
  NG: 'NG',
  SI: 'Si',
  EU: 'Eu',
};

const monthCodes = /^([A-Za-z]+?)([FGHJKMNQUVXZ])(\d)$/;

export function mapFinamSymbol(raw, instruments) {
  const code = String(raw || '').split('@')[0].trim();
  if (!code) return null;
  const exact = instruments.find((i) => i.symbol.toLowerCase() === code.toLowerCase());
  if (exact) return exact.symbol;
  const match = code.match(monthCodes);
  const base = match ? match[1] : code;
  const mapped = BASE_MAP[base.toUpperCase()] || base;
  const inst = instruments.find((i) => i.symbol.toLowerCase() === mapped.toLowerCase());
  return inst ? inst.symbol : null;
}

function commissionOf(trade) {
  const raw = trade.commission;
  const value = raw?.value?.value ?? raw?.value ?? raw?.amount ?? raw;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function toMoscow(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const text = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Moscow',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d);
  return text.replace(' ', 'T');
}

const round = (v, d = 2) => Math.round((Number(v) + Number.EPSILON) * 10 ** d) / 10 ** d;

/**
 * У части исполнений Finam trade_id пустой (например, сделки по 12:15:00).
 * Собираем стабильный ключ из полей, чтобы не потерять их при дедупликации.
 */
export function executionId(t) {
  const tradeId = String(t?.trade_id || '').trim();
  if (tradeId) return tradeId;
  const size = Number(t?.size?.value ?? t?.size) || 0;
  const price = Number(t?.price?.value ?? t?.price) || 0;
  return `${t?.symbol || '?'}|${t?.timestamp || '?'}|${t?.side || '?'}|${size}|${price}`;
}

export function normalizeExecutions(rawTrades, instruments) {
  const out = [];
  const unmapped = new Set();
  for (const t of rawTrades || []) {
    const symbol = mapFinamSymbol(t.symbol, instruments);
    if (!symbol) { unmapped.add(t.symbol); continue; }
    const inst = instruments.find((i) => i.symbol === symbol);
    const qty = Number(t.size?.value ?? t.size);
    const price = Number(t.price?.value ?? t.price);
    const d = new Date(t.timestamp);
    if (!(qty > 0) || !(price > 0) || Number.isNaN(d.getTime())) continue;
    const side = String(t.side).includes('BUY') ? 'buy' : String(t.side).includes('SELL') ? 'sell' : null;
    if (!side) continue;
    out.push({
      id: executionId(t),
      rawSymbol: t.symbol,
      symbol,
      side,
      qty,
      price,
      time: d,
      fee: commissionOf(t),
      point_value: Number(inst?.point_value) || 1,
      tick_size: Number(inst?.tick_size) || null,
    });
  }
  out.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
  return { executions: out, unmapped: [...unmapped] };
}

/**
 * Собирает позицию по каждому инструменту и возвращает закрытые round-trip сделки.
 * Частичное закрытие/докупка/переворот поддерживаются, комиссии распределяются пропорционально.
 */
export function pairExecutions(rawTrades, instruments, accountId) {
  const { executions, unmapped } = normalizeExecutions(rawTrades, instruments);
  const positions = new Map();
  const trades = [];

  for (const e of executions) {
    const signed = e.side === 'buy' ? e.qty : -e.qty;
    const contractKey = e.rawSymbol;
    let p = positions.get(contractKey);
    if (!p || !p.qty) {
      positions.set(contractKey, {
        side: Math.sign(signed), qty: Math.abs(signed), avg: e.price, openTime: e.time,
        entryFees: e.fee, openIds: [e.id], pointValue: e.point_value, tickSize: e.tick_size,
        symbol: e.symbol,
      });
      continue;
    }

    if (Math.sign(signed) === p.side) {
      const total = p.qty + Math.abs(signed);
      p.avg = (p.avg * p.qty + e.price * Math.abs(signed)) / total;
      p.qty = total;
      p.entryFees += e.fee;
      p.openIds.push(e.id);
      continue;
    }

    const closeQty = Math.min(p.qty, Math.abs(signed));
    const entryFeeShare = p.qty ? p.entryFees * (closeQty / p.qty) : 0;
    const exitFeeShare = e.qty ? e.fee * (closeQty / e.qty) : 0;
    const entryTime = toMoscow(p.openTime.toISOString());
    const exitTime = toMoscow(e.time.toISOString());

    trades.push({
      external_id: `finam:${accountId}:${p.openIds[0]}:${e.id}:${round(closeQty, 4)}`,
      symbol: e.symbol,
      side: p.side > 0 ? 'long' : 'short',
      qty: round(closeQty, 4),
      entry_price: p.avg,
      exit_price: e.price,
      entry_time: entryTime,
      exit_time: exitTime,
      fees: round(entryFeeShare + exitFeeShare),
      funding: 0,
      point_value: p.pointValue,
      tick_size: p.tickSize,
      stop_price: null,
      target_price: null,
      setup: 'Finam',
      tags: '',
      mistakes: '',
      emotion: '',
      rating: null,
      notes: `Импорт Finam: ${p.openIds[0]} → ${e.id}`,
      screenshot: '',
    });

    const remainingOpen = p.qty - closeQty;
    const remainingFill = Math.abs(signed) - closeQty;
    if (remainingOpen > 0) {
      p.qty = remainingOpen;
      p.entryFees -= entryFeeShare;
    } else if (remainingFill > 0) {
      positions.set(contractKey, {
        side: Math.sign(signed), qty: remainingFill, avg: e.price, openTime: e.time,
        entryFees: Math.max(0, e.fee - exitFeeShare), openIds: [e.id],
        pointValue: e.point_value, tickSize: e.tick_size, symbol: e.symbol,
      });
    } else {
      positions.delete(contractKey);
    }
  }

  const open = [...positions.entries()].map(([contract, p]) => ({
    symbol: p.symbol,
    contract,
    side: p.side > 0 ? 'long' : 'short',
    qty: p.qty,
    entry_price: p.avg,
    entry_time: toMoscow(p.openTime.toISOString()),
    fees: p.entryFees,
  }));

  return { trades, open, unmapped, executionCount: executions.length };
}
