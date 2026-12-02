import test from 'node:test';
import assert from 'node:assert/strict';
import { computePortfolio, xirr, ASSET_TYPES, OP_TYPES } from '../public/js/portfolio.js';

const account = {
  id: 1, name: 'Test', currency: 'RUB', initial_balance: 1000,
  created_at: '2025-01-01 10:00:00',
};
const sber = {
  id: 1, symbol: 'SBER', name: 'Сбербанк', type: 'stock', sector: 'Финансы',
  issuer: 'Сбербанк', current_price: 150, currency: 'RUB',
};

test('portfolio: покупка, дивиденды, продажа', () => {
  const operations = [
    { id: 1, account_id: 1, asset_id: 1, type: 'buy', date: '2025-01-02', qty: 10, price: 100, fees: 5, amount: 0 },
    { id: 2, account_id: 1, asset_id: 1, type: 'dividend', date: '2025-03-15', amount: 50, qty: 0, price: 0, fees: 0 },
    { id: 3, account_id: 1, asset_id: 1, type: 'sell', date: '2025-06-01', qty: 5, price: 120, fees: 2, amount: 0 },
  ];
  const p = computePortfolio({ account, assets: [sber], operations, today: new Date('2026-01-01T12:00:00') });
  assert.equal(p.positions.length, 1);
  const row = p.positions[0];
  assert.equal(row.qty, 5);
  assert.equal(row.avg, 100.5);
  assert.equal(row.marketValue, 750);
  assert.equal(row.unrealized, 247.5);
  assert.equal(row.realized, 95.5);
  assert.equal(row.income, 50);
  assert.equal(p.cash, 643);
  assert.equal(p.marketValue, 750);
  assert.equal(p.totalValue, 1393);
  assert.equal(p.netInvested, 1000);
  assert.equal(p.profit, 393);
  assert.equal(p.income, 50);
  assert.equal(p.incomeByMonth[0].month, '2025-03');
  assert.equal(p.incomeByMonth[0].total, 50);
  assert.ok(p.xirr > 0.3 && p.xirr < 0.5);
});

test('xirr: 10% за год', () => {
  const rate = xirr([
    { date: '2025-01-01', amount: -1000 },
    { date: '2026-01-01', amount: 1100 },
  ]);
  assert.ok(rate !== null);
  assert.ok(Math.abs(rate - 0.1) < 0.001, `rate=${rate}`);
});

test('portfolio: аллокация по типам и секторам', () => {
  const ofz = {
    id: 2, symbol: 'SU26248', name: 'ОФЗ 26248', type: 'bond', sector: 'Государство',
    issuer: 'Минфин', current_price: 950, currency: 'RUB',
  };
  const fund = {
    id: 3, symbol: 'TMOS', name: 'Тинькофф iMOEX', type: 'fund', sector: 'Фонды',
    issuer: 'Тинькофф', current_price: 7, currency: 'RUB',
  };
  const operations = [
    { id: 1, asset_id: 1, type: 'buy', date: '2025-01-02', qty: 5, price: 100, fees: 0 },
    { id: 2, asset_id: 2, type: 'buy', date: '2025-01-03', qty: 2, price: 900, fees: 0 },
    { id: 3, asset_id: 3, type: 'buy', date: '2025-01-04', qty: 100, price: 7, fees: 0 },
  ];
  const p = computePortfolio({ account, assets: [sber, ofz, fund], operations, today: new Date('2025-02-01') });
  const byType = Object.fromEntries(p.allocationByType.map((x) => [x.key, x]));
  assert.equal(byType.stock.value, 750);
  assert.equal(byType.bond.value, 1900);
  assert.equal(byType.fund.value, 700);
  assert.equal(p.positions.length, 3);
  assert.ok(Math.abs(p.allocationBySector.find((x) => x.key === 'Государство').pct - 1900 / 3350) < 1e-9);
});

test('portfolio: шорт — продажа без бумаг, затем покупка-покрытие', () => {
  const operations = [
    { id: 1, account_id: 1, asset_id: 1, type: 'sell', date: '2025-10-14', qty: 1, price: 722.8, fees: 0 },
    { id: 2, account_id: 1, asset_id: 1, type: 'buy', date: '2025-10-15', qty: 1, price: 713, fees: 0 },
  ];
  const p = computePortfolio({
    account, assets: [{ ...sber, current_price: 700 }], operations, today: new Date('2025-11-01'),
  });
  assert.ok(Math.abs(p.realized - 9.8) < 1e-9);
  assert.equal(p.positions.length, 1, 'закрытая позиция остаётся в истории');
  assert.equal(p.positions[0].qty, 0);
  assert.equal(p.positions[0].unrealized, 0);
  assert.equal(p.cash, 1000 + 722.8 - 713);
});

test('portfolio: незакрытый шорт считается отрицательной стоимостью', () => {
  const operations = [
    { id: 1, account_id: 1, asset_id: 1, type: 'sell', date: '2025-10-14', qty: 2, price: 100, fees: 0 },
  ];
  const p = computePortfolio({
    account, assets: [{ ...sber, current_price: 90 }], operations, today: new Date('2025-11-01'),
  });
  const row = p.positions[0];
  assert.equal(row.qty, -2);
  assert.equal(row.marketValue, -180);
  assert.equal(row.unrealized, 20);
  assert.equal(p.totalValue, 1200 - 180);
});

test('labels', () => {
  assert.equal(ASSET_TYPES.stock, 'Акции');
  assert.equal(OP_TYPES.dividend, 'Дивиденды');
});
