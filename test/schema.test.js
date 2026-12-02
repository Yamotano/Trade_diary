import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const sql = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
const portfolioSql = fs.readFileSync(new URL('../supabase/portfolio.sql', import.meta.url), 'utf8');

const TABLES = ['accounts', 'instruments', 'trades', 'journal', 'cashflows', 'assets', 'operations'];

test('schema: RLS включён для всех пользовательских таблиц', () => {
  for (const table of TABLES) {
    assert.match(sql, new RegExp(`alter table public\\.${table}\\s+enable row level security`, 'i'), table);
  }
});

test('schema: каждая таблица привязана к auth.uid()', () => {
  assert.match(sql, /user_id\s+uuid not null default auth\.uid\(\)/i);
  assert.equal((sql.match(/default auth\.uid\(\)/g) || []).length >= TABLES.length, true);
  assert.match(sql, /grant select, insert, update, delete on public\.accounts/i);
  assert.match(sql, /grant select, insert, update, delete on public\.assets, public\.operations/i);
  assert.match(sql, /grant usage, select on all sequences/i);
});

test('schema: уникальность дневника по пользователю и дате', () => {
  assert.match(sql, /unique \(user_id, date\)/i);
  assert.match(sql, /unique \(user_id, symbol\)/i);
});

test('schema: сделки проверяют владельца счёта в RLS', () => {
  assert.match(sql, /create policy trades_owner on public\.trades/i);
  assert.match(sql, /a\.id = trades\.account_id and a\.user_id = auth\.uid\(\)/i);
});

test('schema: операции проверяют и счёт, и актив', () => {
  assert.match(sql, /create policy operations_owner on public\.operations/i);
  assert.match(sql, /a\.id = operations\.account_id and a\.user_id = auth\.uid\(\)/i);
  assert.match(sql, /s\.id = operations\.asset_id and s\.user_id = auth\.uid\(\)/i);
  assert.match(sql, /create policy assets_owner on public\.assets/i);
});

test('portfolio.sql: отдельная миграция создаёт активы и операции', () => {
  assert.match(portfolioSql, /create table if not exists public\.assets/i);
  assert.match(portfolioSql, /create table if not exists public\.operations/i);
  assert.match(portfolioSql, /alter table public\.assets\s+enable row level security/i);
  assert.match(portfolioSql, /alter table public\.operations\s+enable row level security/i);
  assert.match(portfolioSql, /grant select, insert, update, delete on public\.assets, public\.operations to authenticated, service_role/i);
  assert.match(portfolioSql, /type in \('buy', 'sell', 'dividend', 'coupon', 'fee', 'tax', 'amortization', 'other'\)/i);
});
