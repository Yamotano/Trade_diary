// Проверка Finam Trade API: счёт, последние исполнения и обезличенный sample.
// Запуск: node --env-file=.env scripts/finam-check.mjs
import fs from 'node:fs';
import path from 'node:path';

const API = 'https://api.finam.ru';
const secret = String(process.env.FINAM_SECRET || '').trim();
const days = Math.max(1, Math.min(365, Number(process.env.FINAM_DAYS) || 30));

if (!secret) {
  console.error('Нет FINAM_SECRET. Скопируйте .env.example в .env и вставьте API-токен.');
  process.exit(1);
}

async function request(urlPath, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API}${urlPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = data && (data.message || data.error || data.details) ? JSON.stringify(data) : text;
    throw new Error(`Finam API ${res.status}: ${msg}`);
  }
  return data;
}

try {
  const session = await request('/v1/sessions', { method: 'POST', body: { secret } });
  if (!session?.token) throw new Error('Finam не вернул JWT — проверьте токен');
  const token = session.token;

  const details = await request('/v1/sessions/details', { method: 'POST', body: { token } });
  const accounts = details?.account_ids || [];
  console.log(`JWT получен. Счетов в токене: ${accounts.length}`);
  console.log(`readonly: ${details?.readonly}; действует до: ${details?.expires_at || '—'}`);
  if (details?.readonly === false) {
    console.warn('Внимание: токен не readonly. Для импорта лучше выпустить read-only токен, если Финам это поддерживает.');
  }
  if (!accounts.length) throw new Error('В токене нет счетов');

  const accountId = String(process.env.FINAM_ACCOUNT_ID || accounts[0]);
  if (!accounts.map(String).includes(accountId)) {
    throw new Error(`Счёт ${accountId} не входит в токен. Доступны: ${accounts.join(', ')}`);
  }

  const account = await request(`/v1/accounts/${encodeURIComponent(accountId)}`, { token });
  console.log('Счёт:', JSON.stringify({
    account_id: account.account_id,
    type: account.type,
    status: account.status,
    equity: account.equity?.value,
    first_trade_date: account.first_trade_date,
    open_account_date: account.open_account_date,
  }, null, 2));

  const end = new Date();
  const start = new Date(end.getTime() - days * 864e5);
  const params = new URLSearchParams({
    limit: '1000',
    'interval.start_time': start.toISOString(),
    'interval.end_time': end.toISOString(),
  });
  const history = await request(`/v1/accounts/${encodeURIComponent(accountId)}/trades?${params}`, { token });
  const trades = history?.trades || [];
  console.log(`Исполнений за ${days} дн.: ${trades.length}`);
  if (trades.length) {
    const bySymbol = {};
    for (const t of trades) bySymbol[t.symbol] = (bySymbol[t.symbol] || 0) + 1;
    console.log('Тикеры:', bySymbol);
    console.log('Первое исполнение:', JSON.stringify({
      trade_id: trades[0].trade_id,
      symbol: trades[0].symbol,
      price: trades[0].price?.value,
      size: trades[0].size?.value,
      side: trades[0].side,
      timestamp: trades[0].timestamp,
      commission: trades[0].commission,
    }, null, 2));
  }

  const clean = trades.map((t) => ({
    trade_id: t.trade_id,
    symbol: t.symbol,
    price: t.price?.value,
    size: t.size?.value,
    side: t.side,
    timestamp: t.timestamp,
    order_id: t.order_id,
    commission: t.commission,
    accrued_interest: t.accrued_interest?.value,
    comment: t.comment,
    currency: t.currency,
  }));
  const out = {
    generated_at: new Date().toISOString(),
    account: {
      account_id: account.account_id,
      type: account.type,
      status: account.status,
      equity: account.equity?.value,
      currency: account.cash?.[0]?.currency_code,
      first_trade_date: account.first_trade_date,
      open_account_date: account.open_account_date,
    },
    days,
    trades: clean,
  };
  const file = path.resolve('finam-sample.json');
  fs.writeFileSync(file, JSON.stringify(out, null, 2), 'utf8');
  console.log(`Sample сохранён: ${file}`);
  console.log('Его можно отправлять: токена и секрета в файле нет. Номера счетов/сделок при необходимости замажьте.');
} catch (err) {
  console.error('Ошибка:', err.message);
  process.exit(1);
}
