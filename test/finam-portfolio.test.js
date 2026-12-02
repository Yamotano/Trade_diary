import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPortfolio, portfolioPositions, isPortfolioExecution, assetSymbol, assetType } from '../scripts/finam-portfolio.mjs';

const exec = (id, symbol, side, size, price, timestamp, commission = 0) => ({
  trade_id: id,
  symbol,
  side: `SIDE_${side}`,
  size: { value: String(size) },
  price: { value: String(price) },
  timestamp,
  commission: { value: { value: String(commission) } },
});

test('finam portfolio: фьючерсы не попадают в портфель', () => {
  assert.equal(isPortfolioExecution({ symbol: 'CRZ6@RTSX' }), false);
  assert.equal(isPortfolioExecution({ symbol: 'SiZ6@RTSX' }), false);
  assert.equal(isPortfolioExecution({ symbol: 'SBER@MISX' }), true);
  assert.equal(isPortfolioExecution({ symbol: 'RU000A10CDZ5@MISX' }), true);
});

test('finam portfolio: тикер и тип бумаги', () => {
  assert.equal(assetSymbol('SBER@MISX'), 'SBER');
  assert.equal(assetType('SBER'), 'stock');
  assert.equal(assetType('RU000A10CDZ5'), 'bond');
  assert.equal(assetType('TMOS'), 'stock');
});

test('finam portfolio: покупки, продажи и активы из исполнений', () => {
  const raw = [
    exec('1', 'SBER@MISX', 'BUY', 10, 280, '2026-09-16T07:10:00Z'),
    exec('2', 'SBER@MISX', 'SELL', 4, 290, '2026-09-20T07:10:00Z'),
    exec('3', 'RU000A10CDZ5@MISX', 'BUY', 1, 975, '2026-09-01T07:10:00Z'),
    exec('4', 'CRZ6@RTSX', 'BUY', 1, 12.3, '2026-10-22T07:10:00Z', 0.57),
  ];
  const { operations, assets, skipped } = buildPortfolio(raw, '1021994');

  assert.equal(skipped.length, 0);
  assert.equal(operations.length, 3);
  assert.deepEqual(operations.map((o) => o.type), ['buy', 'buy', 'sell']);
  assert.deepEqual(operations.map((o) => o.date), ['2026-09-01', '2026-09-16', '2026-09-20']);

  const bondOp = operations[0];
  assert.equal(bondOp.symbol, 'RU000A10CDZ5');
  assert.equal(bondOp.amount, 975);
  assert.equal(bondOp.external_id, 'finam:1021994:3');

  const sberBuy = operations[1];
  assert.equal(sberBuy.symbol, 'SBER');
  assert.equal(sberBuy.qty, 10);
  assert.equal(sberBuy.amount, 2800);
  assert.equal(operations[2].type, 'sell');
  assert.equal(operations[2].external_id, 'finam:1021994:2');

  assert.equal(assets.length, 2);
  const sber = assets.find((a) => a.symbol === 'SBER');
  assert.equal(sber.type, 'stock');
  assert.equal(sber.current_price, 290, 'цена берётся из последнего исполнения');
  assert.equal(sber.price_date, '2026-09-20');
  const bond = assets.find((a) => a.symbol === 'RU000A10CDZ5');
  assert.equal(bond.type, 'bond');
  assert.equal(bond.sector, 'Облигации');
});

test('finam portfolio: остатки на руках после импорта', () => {
  const raw = [
    exec('1', 'SBER@MISX', 'BUY', 10, 280, '2026-09-16T07:10:00Z'),
    exec('2', 'SBER@MISX', 'SELL', 4, 290, '2026-09-20T07:10:00Z'),
    exec('3', 'TATN@MISX', 'BUY', 1, 620, '2026-10-23T07:10:00Z'),
    exec('4', 'TATN@MISX', 'SELL', 1, 641, '2026-10-27T07:10:00Z'),
  ];
  const { operations } = buildPortfolio(raw, '1');
  const holdings = portfolioPositions(operations);
  assert.equal(holdings.length, 1);
  assert.equal(holdings[0].symbol, 'SBER');
  assert.equal(holdings[0].qty, 6);
  assert.equal(Math.round(holdings[0].cost), 1680);
});

test('finam portfolio: некорректные исполнения пропускаются', () => {
  const raw = [
    exec('1', 'SBER@MISX', 'BUY', 0, 280, '2026-09-16T07:10:00Z'),
    { trade_id: '2', symbol: 'GAZP@MISX', side: 'SIDE_BUY', size: '1', price: '0', timestamp: '2026-09-16T07:10:00Z' },
    exec('3', 'GAZP@MISX', 'BUY', 1, 130, 'not-a-date'),
  ];
  const { operations, skipped } = buildPortfolio(raw, '1');
  assert.equal(operations.length, 0);
  assert.equal(skipped.length, 3);
});
