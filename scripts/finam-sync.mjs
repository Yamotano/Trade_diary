// Sync Finam Trade API → Supabase или локальная SQLite.
// Запуск (dry-run): node --env-file=.env scripts/finam-sync.mjs
// Запись в Supabase: node --env-file=.env scripts/finam-sync.mjs --write
// Запись локально:   node --env-file=.env scripts/finam-sync.mjs --local
// Проверка sample:   node --env-file=.env scripts/finam-sync.mjs --file finam-sample.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { pairExecutions, executionId } from './finam-pair.mjs';
import { buildPortfolio, portfolioPositions } from './finam-portfolio.mjs';
import { DEFAULT_INSTRUMENTS } from '../public/js/cloud.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FINAM_API = 'https://api.finam.ru';
const args = process.argv.slice(2);
const has = (name) => args.includes(name);
const argValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};

const WRITE = has('--write');
const LOCAL = has('--local');
const LIST_ALL = has('--list');
const NO_QUOTES = has('--no-quotes');
const FILE = argValue('--file');
const SINCE_ARG = argValue('--since');
const DAYS_ARG = argValue('--days');
const WINDOW_DAYS = Number(argValue('--window')) || 90;
const PAUSE_MS = Number(argValue('--pause')) || 800;
const SAVE = argValue('--save');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const env = process.env;
const secret = String(env.FINAM_SECRET || '').trim();
const supabaseUrl = String(env.SUPABASE_URL || env.FD_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const serviceKey = String(env.SUPABASE_SERVICE_ROLE_KEY || env.FD_SUPABASE_SERVICE_KEY || '').trim();
const userId = String(env.FD_USER_ID || '').trim();
const appAccountId = Number(env.FD_ACCOUNT_ID || 0);

async function parseResponse(res) {
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = data && (data.message || data.error_description || data.error || data.details)
      ? JSON.stringify(data) : text;
    throw new Error(`HTTP ${res.status}: ${msg}`);
  }
  return data;
}

function supabaseHeaders(extra = {}) {
  const headers = { apikey: serviceKey, 'Content-Type': 'application/json', ...extra };
  if (serviceKey.startsWith('eyJ')) headers.Authorization = `Bearer ${serviceKey}`;
  return headers;
}

async function finam(path, { token, method = 'GET', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${FINAM_API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return parseResponse(res);
}

/** Finam отвечает 429 при частых запросах: ждём и повторяем. */
async function finamRetry(path, options, attempt = 0) {
  const headers = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${FINAM_API}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if ((res.status === 429 || res.status >= 500) && attempt < 6) {
    const retryAfter = Number(res.headers.get('retry-after'));
    const wait = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(60000, retryAfter * 1000)
      : Math.min(30000, 1500 * 2 ** attempt);
    console.log(`Finam: ${res.status}, пауза ${(wait / 1000).toFixed(1)} с и повтор (${attempt + 1}/6)`);
    await sleep(wait);
    return finamRetry(path, options, attempt + 1);
  }
  return parseResponse(res);
}

async function authFinam() {
  if (!secret) throw new Error('Нет FINAM_SECRET в .env');
  const session = await finam('/v1/sessions', { method: 'POST', body: { secret } });
  if (!session?.token) throw new Error('Finam не вернул JWT');
  return session.token;
}

async function fetchFinamData({ since, days }) {
  const token = await authFinam();
  const details = await finam('/v1/sessions/details', { method: 'POST', body: { token } });
  const accounts = details?.account_ids || [];
  if (!accounts.length) throw new Error('В токене нет счетов');
  const finamAccountId = String(env.FINAM_ACCOUNT_ID || accounts[0]);
  if (!accounts.map(String).includes(finamAccountId)) {
    throw new Error(`Счёт ${finamAccountId} не входит в токен: ${accounts.join(', ')}`);
  }
  const account = await finam(`/v1/accounts/${encodeURIComponent(finamAccountId)}`, { token });

  let start;
  if (since) start = new Date(since);
  else if (days) start = new Date(Date.now() - days * 864e5);
  else if (account.first_trade_date) start = new Date(account.first_trade_date);
  else start = new Date(Date.now() - 365 * 864e5);
  if (Number.isNaN(start.getTime())) throw new Error(`Некорректная дата начала: ${since || days}`);
  const end = new Date();

  const collected = new Map();
  let cursor = start;
  const step = Math.max(1, WINDOW_DAYS) * 864e5;
  let request = 0;
  while (cursor < end) {
    const to = new Date(Math.min(cursor.getTime() + step, end.getTime()));
    const params = new URLSearchParams({
      limit: '1000',
      'interval.start_time': cursor.toISOString(),
      'interval.end_time': to.toISOString(),
    });
    if (request++) await sleep(PAUSE_MS);
    const data = await finamRetry(`/v1/accounts/${encodeURIComponent(finamAccountId)}/trades?${params}`, { token });
    for (const t of data?.trades || []) collected.set(executionId(t), t);
    console.log(`Finam: ${cursor.toISOString().slice(0, 10)} → ${to.toISOString().slice(0, 10)} · ${data?.trades?.length || 0}`);
    cursor = to;
  }

  return { account, finamAccountId, trades: [...collected.values()] };
}

async function loadSupabaseInstruments() {
  if (!supabaseUrl || !serviceKey || !userId) return DEFAULT_INSTRUMENTS;
  const params = new URLSearchParams({ select: '*', user_id: `eq.${userId}`, order: 'symbol.asc' });
  const res = await fetch(`${supabaseUrl}/rest/v1/instruments?${params}`, { headers: supabaseHeaders() });
  const rows = await parseResponse(res);
  return Array.isArray(rows) && rows.length ? rows : DEFAULT_INSTRUMENTS;
}

async function resolveAppAccountId() {
  if (appAccountId > 0) return appAccountId;
  if (!supabaseUrl || !serviceKey || !userId) return 0;
  const params = new URLSearchParams({ select: 'id,name', user_id: `eq.${userId}`, order: 'id.asc', limit: '1' });
  const res = await fetch(`${supabaseUrl}/rest/v1/accounts?${params}`, { headers: supabaseHeaders() });
  const rows = await parseResponse(res);
  if (!Array.isArray(rows) || !rows.length) throw new Error('В Supabase нет счёта — создайте его в приложении');
  return Number(rows[0].id);
}

async function upsertTrades(trades, accountId = null) {
  if (!supabaseUrl || !serviceKey || !userId) {
    throw new Error('Для --write нужны SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY и FD_USER_ID в .env');
  }
  const accId = accountId || await resolveAppAccountId();
  if (!accId) throw new Error('Не найден FD_ACCOUNT_ID и счёт в Supabase');
  let inserted = 0;
  for (let i = 0; i < trades.length; i += 100) {
    const chunk = trades.slice(i, i + 100).map((t) => ({ ...t, user_id: userId, account_id: accId }));
    const res = await fetch(`${supabaseUrl}/rest/v1/trades?on_conflict=user_id,external_id`, {
      method: 'POST',
      headers: supabaseHeaders({ Prefer: 'resolution=ignore-duplicates,return=representation' }),
      body: JSON.stringify(chunk),
    });
    const rows = await parseResponse(res);
    inserted += Array.isArray(rows) ? rows.length : 0;
  }
  return inserted;
}

/** Активы и операции портфеля в Supabase (идемпотентно по external_id). */
async function upsertPortfolio(accountId, portfolio) {
  if (!supabaseUrl || !serviceKey || !userId) {
    throw new Error('Для --write нужны SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY и FD_USER_ID в .env');
  }
  if (!portfolio.assets.length && !portfolio.operations.length) return { assets: 0, operations: 0 };

  const assetIds = new Map();
  for (let i = 0; i < portfolio.assets.length; i += 100) {
    // Только реальные колонки таблицы: в объекте есть служебные поля вроде quoted.
    const chunk = portfolio.assets.slice(i, i + 100).map((a) => ({
      user_id: userId,
      symbol: a.symbol,
      name: a.name || a.symbol,
      type: a.type,
      currency: a.currency || 'RUB',
      sector: a.sector || '',
      issuer: a.issuer || '',
      face_value: a.face_value ?? null,
      coupon_rate: a.coupon_rate ?? null,
      maturity_date: a.maturity_date ?? null,
      current_price: a.quoted ? (a.current_price ?? null) : null,
      price_date: a.quoted ? (a.price_date ?? null) : null,
    }));
    const res = await fetch(`${supabaseUrl}/rest/v1/assets?on_conflict=user_id,symbol`, {
      method: 'POST',
      headers: supabaseHeaders({ Prefer: 'resolution=merge-duplicates,return=representation' }),
      body: JSON.stringify(chunk),
    });
    const rows = await parseResponse(res);
    for (const row of Array.isArray(rows) ? rows : []) assetIds.set(row.symbol, row.id);
  }

  const payload = portfolio.operations
    .map((op) => ({
      user_id: userId,
      account_id: accountId,
      asset_id: assetIds.get(op.symbol) ?? null,
      external_id: op.external_id,
      type: op.type,
      date: op.date,
      qty: op.qty,
      price: op.price,
      amount: op.amount,
      fees: op.fees,
      currency: op.currency,
      note: op.note,
    }))
    .filter((op) => op.asset_id);

  let inserted = 0;
  async function postOperations(rows, withExternalId) {
    let count = 0;
    for (let i = 0; i < rows.length; i += 100) {
      const chunk = rows.slice(i, i + 100).map((row) => {
        if (withExternalId) return row;
        const { external_id: _skip, ...rest } = row;
        return rest;
      });
      const url = withExternalId
        ? `${supabaseUrl}/rest/v1/operations?on_conflict=user_id,external_id`
        : `${supabaseUrl}/rest/v1/operations`;
      const res = await fetch(url, {
        method: 'POST',
        headers: supabaseHeaders({
          Prefer: withExternalId
            ? 'resolution=ignore-duplicates,return=representation'
            : 'return=representation',
        }),
        body: JSON.stringify(chunk),
      });
      const rows2 = await parseResponse(res);
      count += Array.isArray(rows2) ? rows2.length : 0;
    }
    return count;
  }

  try {
    inserted = await postOperations(payload, true);
  } catch (e) {
    const missingColumn = e.code === 'PGRST204' || /external_id/.test(String(e.message || ''));
    if (!missingColumn) throw e;
    // В таблице ещё нет external_id: дедуплицируем по заметке, чтобы не плодить дубли.
    console.log('В таблице operations нет колонки external_id — дедупликация по заметке.');
    console.log('Выполните supabase/finam.sql в SQL Editor, чтобы включить идемпотентный импорт.');
    const existingRes = await fetch(
      `${supabaseUrl}/rest/v1/operations?account_id=eq.${accountId}&select=note`,
      { headers: supabaseHeaders() },
    );
    const existing = await parseResponse(existingRes);
    const notes = new Set((Array.isArray(existing) ? existing : []).map((o) => o.note));
    const fresh = payload.filter((op) => !notes.has(op.note));
    inserted = await postOperations(fresh, false);
  }
  return { assets: assetIds.size, operations: inserted };
}

function pnl(t) {
  const dir = t.side === 'short' ? -1 : 1;
  return dir * (t.exit_price - t.entry_price) * t.qty * t.point_value - t.fees;
}

function money(v) {
  return `${new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v)} ₽`;
}

async function finamSession() {
  if (!secret) throw new Error('Нет FINAM_SECRET в .env');
  const session = await finam('/v1/sessions', { method: 'POST', body: { secret } });
  if (!session?.token) throw new Error('Finam не вернул JWT');
  return session.token;
}

/** Название, тип и номинал бумаги: /v1/assets/{symbol}. */
async function fetchFinamAsset(token, symbol, accountId) {
  const url = `${FINAM_API}/v1/assets/${encodeURIComponent(symbol)}?account_id=${encodeURIComponent(accountId)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) return null;
  return res.json();
}

/** Последняя цена: у облигаций в процентах от номинала. */
async function fetchFinamQuote(token, symbol) {
  const res = await fetch(`${FINAM_API}/v1/instruments/${encodeURIComponent(symbol)}/quotes/latest`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const data = await res.json();
  const quote = data?.quote || {};
  return Number(quote.last?.value ?? quote.last ?? quote.bid?.value ?? quote.bid) || 0;
}

/** Подтягивает рыночные цены и параметры бумаг, иначе портфель считается по ценам сделок. */
async function refreshQuotes(assets, accountId) {
  if (!assets.length) return 0;
  const token = await finamSession();
  const today = new Date().toISOString().slice(0, 10);
  let updated = 0;
  for (const asset of assets) {
    const symbol = `${asset.symbol}@MISX`;
    let meta = null;
    let last = 0;
    try {
      meta = await fetchFinamAsset(token, symbol, accountId);
      await sleep(PAUSE_MS);
      last = await fetchFinamQuote(token, symbol);
      await sleep(PAUSE_MS);
    } catch { /* нет связи по бумаге — остаётся цена сделки */ }

    if (meta) {
      if (meta.name) asset.name = meta.name;
      if (meta.type === 'BONDS') asset.type = 'bond';
      else if (meta.type === 'EQUITIES') asset.type = 'stock';
      else if (meta.type === 'FUNDS') asset.type = 'fund';
      const face = Number(meta.bond_details?.bond_face_value?.value) || null;
      if (face) asset.face_value = face;
    }
    if (last > 0) {
      asset.current_price = asset.type === 'bond' && asset.face_value
        ? Math.round((last / 100) * asset.face_value * 10000) / 10000
        : last;
      asset.price_date = today;
      asset.quoted = true;
      updated++;
    }
  }
  return updated;
}

/** Нетто-движение денег по операциям портфеля (без начального капитала). */
function operationsCashEffect(operations) {
  let effect = 0;
  for (const op of operations) {
    const fees = Number(op.fees) || 0;
    if (op.type === 'buy') effect -= op.qty * op.price + fees;
    else if (op.type === 'sell') effect += op.qty * op.price - fees;
    else if (op.type === 'dividend' || op.type === 'coupon') effect += Number(op.amount) || 0;
    else if (op.type === 'fee' || op.type === 'tax') effect -= Number(op.amount) || 0;
  }
  return effect;
}

/** Локальная база SQLite: тот же файл, что у server.js. */function openLocalDb() {
  const file = process.env.DB_FILE || path.join(ROOT, 'data', 'journal.db');
  if (!fs.existsSync(file)) throw new Error(`Нет локальной базы ${file} — запустите server.js хотя бы раз`);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  const tradeCols = db.prepare('PRAGMA table_info(trades)').all().map((c) => c.name);
  if (!tradeCols.includes('external_id')) db.exec('ALTER TABLE trades ADD COLUMN external_id TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_trades_external ON trades(external_id)');
  const opCols = db.prepare('PRAGMA table_info(operations)').all().map((c) => c.name);
  if (opCols.length && !opCols.includes('external_id')) db.exec('ALTER TABLE operations ADD COLUMN external_id TEXT');
  if (opCols.length) db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_operations_external ON operations(external_id)');
  return { db, file };
}

/** Счёт для импорта: FD_ACCOUNT_ID, существующий «Finam <id>» или новый. */
function ensureLocalAccount(db, finamAccountId, initial) {
  const configured = Number(env.FD_ACCOUNT_ID || 0);
  if (configured) {
    const row = db.prepare('SELECT id FROM accounts WHERE id = ?').get(configured);
    if (!row) throw new Error(`FD_ACCOUNT_ID=${configured} не найден в локальной базе`);
    return configured;
  }
  const name = `Finam ${finamAccountId}`;
  const existing = db.prepare('SELECT id FROM accounts WHERE name = ?').get(name);
  if (existing) return Number(existing.id);
  const r = db.prepare('INSERT INTO accounts(name, broker, currency, initial_balance) VALUES(?,?,?,?)')
    .run(name, 'Finam Trade API', 'RUB', Math.round(initial * 100) / 100);
  return Number(r.lastInsertRowid);
}

function writeLocal(db, trades, accountId) {
  const columns = ['account_id', 'external_id', 'symbol', 'side', 'qty', 'entry_price', 'exit_price',
    'entry_time', 'exit_time', 'fees', 'funding', 'point_value', 'tick_size', 'stop_price', 'target_price',
    'setup', 'tags', 'mistakes', 'emotion', 'rating', 'notes', 'screenshot'];
  const stmt = db.prepare(`INSERT OR IGNORE INTO trades(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`);
  let inserted = 0;
  db.exec('BEGIN');
  try {
    for (const t of trades) {
      const row = { ...t, account_id: accountId };
      const r = stmt.run(...columns.map((c) => (row[c] === undefined ? null : row[c])));
      inserted += r.changes;
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return inserted;
}

/** Активы и операции портфеля: акции, облигации, фонды. */
function writeLocalPortfolio(db, accountId, portfolio) {
  const upsertAsset = db.prepare(`INSERT INTO assets(symbol, name, type, currency, sector, issuer, face_value, coupon_rate, maturity_date, current_price, price_date)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(symbol) DO UPDATE SET
      current_price = CASE WHEN excluded.current_price IS NOT NULL AND excluded.current_price > 0
        THEN excluded.current_price ELSE assets.current_price END,
      price_date = CASE WHEN excluded.current_price IS NOT NULL AND excluded.current_price > 0
        THEN excluded.price_date ELSE assets.price_date END,
      name = CASE WHEN assets.name IS NULL OR assets.name = assets.symbol THEN excluded.name ELSE assets.name END,
      face_value = COALESCE(assets.face_value, excluded.face_value),
      coupon_rate = COALESCE(assets.coupon_rate, excluded.coupon_rate),
      maturity_date = COALESCE(assets.maturity_date, excluded.maturity_date)`);
  const assetId = db.prepare('SELECT id FROM assets WHERE symbol = ?');
  const insertOp = db.prepare(`INSERT OR IGNORE INTO operations(account_id, asset_id, external_id, type, date, qty, price, amount, fees, currency, note)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let assetsAdded = 0;
  let operationsAdded = 0;
  db.exec('BEGIN');
  try {
    for (const a of portfolio.assets) {
      const before = assetId.get(a.symbol);
      // Цену из сделки не затираем поверх рыночной: пишем только свежую котировку или новый актив.
      const price = a.quoted || !before ? (a.current_price ?? null) : null;
      const priceDate = a.quoted || !before ? (a.price_date ?? null) : null;
      upsertAsset.run(
        a.symbol, a.name, a.type, a.currency, a.sector || '', a.issuer || '',
        a.face_value ?? null, a.coupon_rate ?? null, a.maturity_date ?? null,
        price, priceDate,
      );
      if (!before) assetsAdded++;
    }
    for (const op of portfolio.operations) {
      const asset = assetId.get(op.symbol);
      if (!asset) continue;
      const r = insertOp.run(accountId, asset.id, op.external_id, op.type, op.date, op.qty, op.price, op.amount, op.fees, op.currency, op.note);
      operationsAdded += r.changes;
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { assetsAdded, operationsAdded };
}

function summaries(trades) {
  const byYear = new Map();
  const bySymbol = new Map();
  for (const t of trades) {
    const year = String(t.exit_time || t.entry_time || '').slice(0, 4) || '—';
    const y = byYear.get(year) || { year, count: 0, pnl: 0 };
    y.count++;
    y.pnl += pnl(t);
    byYear.set(year, y);
    const s = bySymbol.get(t.symbol) || { symbol: t.symbol, count: 0, pnl: 0 };
    s.count++;
    s.pnl += pnl(t);
    bySymbol.set(t.symbol, s);
  }
  return {
    byYear: [...byYear.values()].sort((a, b) => a.year.localeCompare(b.year)),
    bySymbol: [...bySymbol.values()].sort((a, b) => b.pnl - a.pnl),
  };
}

try {
  let rawTrades;
  let finamAccountId;
  let finamEquity = 0;
  let sourceLabel;
  if (FILE) {
    const sample = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    rawTrades = sample.trades || [];
    finamAccountId = String(env.FINAM_ACCOUNT_ID || sample.account?.account_id || 'unknown');
    finamEquity = Number(sample.account?.equity?.value ?? sample.account?.equity) || 0;
    sourceLabel = `файл ${FILE}`;
  } else {
    const days = DAYS_ARG ? Number(DAYS_ARG) : null;
    const since = SINCE_ARG || env.FINAM_SINCE || null;
    const data = await fetchFinamData({ since, days });
    rawTrades = data.trades;
    finamAccountId = data.finamAccountId;
    finamEquity = Number(data.account.equity?.value ?? data.account.equity) || 0;
    sourceLabel = `Finam, счёт ${finamAccountId}`;
    console.log(`Счёт: equity=${data.account.equity?.value || data.account.equity || '—'}, first_trade=${data.account.first_trade_date || '—'}`);
  }

  if (SAVE) {
    fs.writeFileSync(SAVE, JSON.stringify({ account: { account_id: finamAccountId }, saved_at: new Date().toISOString(), trades: rawTrades }, null, 2));
    console.log(`Исполнения сохранены: ${SAVE} (${rawTrades.length})`);
  }

  const instruments = FILE ? DEFAULT_INSTRUMENTS : await loadSupabaseInstruments();
  const result = pairExecutions(rawTrades, instruments, finamAccountId);
  const total = result.trades.reduce((s, t) => s + pnl(t), 0);

  console.log(`\nИсточник: ${sourceLabel}`);
  console.log(`Исполнений: ${result.executionCount}; закрытых сделок: ${result.trades.length}; открытых: ${result.open.length}`);
  if (result.unmapped.length) console.log(`Не смапились (пропущены): ${result.unmapped.join(', ')}`);
  if (result.trades.length) {
    console.log(`Период: ${result.trades[0].entry_time.slice(0, 10)} — ${result.trades[result.trades.length - 1].exit_time.slice(0, 10)}`);
  }

  const shown = LIST_ALL ? result.trades : result.trades.slice(-25);
  const rows = shown.map((t) => ({
    date: t.entry_time.slice(0, 16).replace('T', ' '),
    symbol: t.symbol,
    side: t.side === 'long' ? 'лонг' : 'шорт',
    qty: t.qty,
    entry: t.entry_price,
    exit: t.exit_price,
    fees: t.fees,
    pnl: Number(pnl(t).toFixed(2)),
  }));
  if (rows.length) console.table(rows);
  if (!LIST_ALL && result.trades.length > shown.length) {
    console.log(`Показаны последние ${shown.length} из ${result.trades.length}. Все: --list`);
  }

  const { byYear, bySymbol } = summaries(result.trades);
  if (byYear.length) {
    console.log('\nПо годам:');
    console.table(byYear.map((y) => ({ год: y.year, сделок: y.count, 'P&L': Number(y.pnl.toFixed(2)) })));
  }
  if (bySymbol.length) {
    console.log('По инструментам:');
    console.table(bySymbol.map((s) => ({ тикер: s.symbol, сделок: s.count, 'P&L': Number(s.pnl.toFixed(2)) })));
  }
  console.log(`Итого P&L по закрытым: ${money(total)}`);

  const portfolio = buildPortfolio(rawTrades, finamAccountId);
  const holdings = portfolioPositions(portfolio.operations);

  let quoted = 0;
  if (!NO_QUOTES && portfolio.assets.length) {
    quoted = await refreshQuotes(portfolio.assets, finamAccountId);
    console.log(`\nКотировки Finam: обновлено ${quoted} из ${portfolio.assets.length} бумаг`);
  }

  const priceBySymbol = new Map(portfolio.assets.map((a) => [a.symbol, a.current_price]));
  const marketValue = holdings.reduce((s, h) => s + h.qty * (priceBySymbol.get(h.symbol) || 0), 0);

  if (portfolio.operations.length) {
    console.log(`\nПортфель: ${portfolio.assets.length} бумаг, ${portfolio.operations.length} операций`);
    console.table(portfolio.operations.map((op) => ({
      date: op.date,
      symbol: op.symbol,
      type: op.type === 'buy' ? 'покупка' : 'продажа',
      qty: op.qty,
      price: op.price,
      amount: op.amount,
    })));
    if (holdings.length) {
      console.log('На руках:');
      console.table(holdings.map((p) => ({
        тикер: p.symbol,
        количество: p.qty,
        себестоимость: Math.round(p.cost),
        'цена сейчас': priceBySymbol.get(p.symbol) || '—',
        'стоимость': Math.round(p.qty * (priceBySymbol.get(p.symbol) || 0)),
      })));
    }
    if (finamEquity) {
      console.log(`Бумаги: ${money(marketValue)}; свободные деньги по брокеру: ${money(finamEquity - marketValue)}`);
    }
  }

  if (LOCAL) {
    const { db, file } = openLocalDb();
    // Стартовый капитал подбираем так, чтобы стоимость портфеля совпала с equity брокера.
    const initial = finamEquity
      ? finamEquity - marketValue - total - operationsCashEffect(portfolio.operations)
      : 0;
    const accountId = ensureLocalAccount(db, finamAccountId, initial);
    const inserted = writeLocal(db, result.trades, accountId);
    const pf = writeLocalPortfolio(db, accountId, portfolio);
    console.log(`Записано в ${path.relative(process.cwd(), file) || file} (счёт #${accountId}): `
      + `фьючерсных сделок +${inserted}, активов +${pf.assetsAdded}, операций +${pf.operationsAdded}`);
    db.close();
  } else if (WRITE) {
    const accountId = await resolveAppAccountId();
    const inserted = await upsertTrades(result.trades, accountId);
    const cloudPortfolio = await upsertPortfolio(accountId, portfolio);
    console.log(`Записано в Supabase: сделок +${inserted}, активов ${cloudPortfolio.assets}, операций +${cloudPortfolio.operations}`);
  } else {
    console.log('Это dry-run. Для записи добавьте --local (SQLite) или --write (Supabase).');
  }
} catch (err) {
  console.error('Ошибка:', err.message);
  process.exit(1);
}
