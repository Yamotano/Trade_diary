import test from 'node:test';
import assert from 'node:assert/strict';
import { pairExecutions, mapFinamSymbol, toMoscow } from '../scripts/finam-pair.mjs';
import { DEFAULT_INSTRUMENTS } from '../public/js/cloud.js';

const exec = (id, side, size, price, timestamp, commission, symbol = 'CRZ6@RTSX') => ({
  trade_id: id,
  symbol,
  price: String(price),
  size: String(size),
  side,
  timestamp,
  ...(commission ? { commission: { value: { value: String(commission) } } } : {}),
});

test('mapFinamSymbol: CRZ6 → CNY, SiZ6 → Si, bond → null', () => {
  assert.equal(mapFinamSymbol('CRZ6@RTSX', DEFAULT_INSTRUMENTS), 'CNY');
  assert.equal(mapFinamSymbol('SiZ6@RTSX', DEFAULT_INSTRUMENTS), 'Si');
  assert.equal(mapFinamSymbol('RTSZ6@RTSX', DEFAULT_INSTRUMENTS), 'RTS');
  assert.equal(mapFinamSymbol('BRF7@RTSX', DEFAULT_INSTRUMENTS), 'BR');
  assert.equal(mapFinamSymbol('GDZ6@RTSX', DEFAULT_INSTRUMENTS), 'GOLD');
  assert.equal(mapFinamSymbol('RU000A10ETQ6@MISX', DEFAULT_INSTRUMENTS), null);
});

test('toMoscow: UTC → московское время без секунд', () => {
  assert.equal(toMoscow('2026-11-03T06:12:50Z'), '2026-11-03T09:12');
});

test('pairExecutions: две короткие сделки CNY и пропуск облигации', () => {
  const raw = [
    exec('s1', 'SIDE_SELL', 1, 12.410, '2026-11-03T06:12:50Z'),
    exec('b1', 'SIDE_BUY', 1, 12.329, '2026-11-03T11:05:01Z', 0.57),
    exec('bond', 'SIDE_BUY', 1, 985.2, '2026-11-19T06:28:47Z', null, 'RU000A10ETQ6@MISX'),
    exec('s2', 'SIDE_SELL', 1, 12.464, '2026-11-05T08:16:15Z'),
    exec('b2', 'SIDE_BUY', 1, 12.386, '2026-11-05T19:37:12Z', 0.57),
  ];
  const res = pairExecutions(raw, DEFAULT_INSTRUMENTS, 'ACC');
  assert.equal(res.executionCount, 4);
  assert.equal(res.trades.length, 2);
  assert.deepEqual(res.unmapped, ['RU000A10ETQ6@MISX']);
  assert.equal(res.trades[0].symbol, 'CNY');
  assert.equal(res.trades[0].side, 'short');
  assert.equal(res.trades[0].qty, 1);
  assert.equal(res.trades[0].entry_price, 12.41);
  assert.equal(res.trades[0].exit_price, 12.329);
  assert.equal(res.trades[0].fees, 0.57);
  assert.equal(res.trades[0].entry_time, '2026-11-03T09:12');
  assert.equal(res.trades[0].exit_time, '2026-11-03T14:05');
  assert.ok(res.trades[0].external_id.startsWith('finam:ACC:s1:b1'));
  assert.equal(res.trades[1].exit_price, 12.386);
  assert.equal(res.open.length, 0);
});

test('pairExecutions: частичное закрытие и переворот', () => {
  const raw = [
    exec('b1', 'SIDE_BUY', 2, 100, '2026-11-03T06:00:00Z', 2),
    exec('s1', 'SIDE_SELL', 1, 110, '2026-11-03T07:00:00Z', 1),
    exec('s2', 'SIDE_SELL', 2, 120, '2026-11-03T08:00:00Z', 2),
    exec('b2', 'SIDE_BUY', 1, 115, '2026-11-03T09:00:00Z', 1),
  ];
  const res = pairExecutions(raw, DEFAULT_INSTRUMENTS, 'ACC');
  assert.equal(res.trades.length, 3);
  assert.equal(res.trades[0].qty, 1);
  assert.equal(res.trades[0].fees, 2);
  assert.equal(res.trades[1].qty, 1);
  assert.equal(res.trades[1].side, 'long');
  assert.equal(res.trades[2].side, 'short');
  assert.equal(res.trades[2].entry_price, 120);
  assert.equal(res.trades[2].exit_price, 115);
  assert.equal(res.open.length, 0);
});
