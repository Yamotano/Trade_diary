// Портфель MOEX: обзор, операции и справочник активов.
import { store } from '../store.js';
import { ASSET_TYPES, OP_TYPES } from '../portfolio.js';
import { money, signedMoney, num, numTrim, cls, pct, signedPct, fmtDate, fmtDateShort, escapeHtml, escapeAttr, plural } from '../format.js';
import { icon, emptyState } from '../components.js';
import { donut, columnChart } from '../charts.js';
import { openOperationForm, openAssetForm } from '../portfolio-forms.js';

const TABS = [
  { key: '', label: 'Обзор' },
  { key: 'operations', label: 'Операции' },
  { key: 'assets', label: 'Активы' },
];

const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const TYPE_COLORS = { stock: 'var(--green)', bond: '#5b8def', fund: '#e0a03a', currency: '#8f7de8', other: 'var(--muted-2)' };

const view = { opFilter: 'all' };

function currentTab() {
  const raw = location.hash.replace(/^#\/?/, '');
  const parts = raw.split('/');
  const key = parts[1] || '';
  return TABS.some((t) => t.key === key) ? key : '';
}

function tabHref(key) { return key ? `#/portfolio/${key}` : '#/portfolio'; }

function tabsHtml(active) {
  return `<div class="pf-tabs">
    <div class="seg">${TABS.map((t) => `<a class="seg-link ${active === t.key ? 'active' : ''}" href="${tabHref(t.key)}">${t.label}</a>`).join('')}</div>
  </div>`;
}

function bindTabs(root) {
  root.querySelector('[data-new-asset]')?.addEventListener('click', () => openAssetForm());
  root.querySelector('[data-new-op]')?.addEventListener('click', () => openOperationForm());
}

function migrationCard() {
  return `<div class="card" style="margin-top:4px">${emptyState({
    iconName: 'layers',
    title: 'Портфель ещё не включён в базе',
    text: 'Выполните supabase/portfolio.sql в Supabase → SQL Editor — появятся таблицы активов и операций. После этого обновите страницу.',
  })}</div>`;
}

const typeLabel = (t) => ASSET_TYPES[t] || 'Другое';
const opLabel = (t) => OP_TYPES[t] || t;

function typeBadge(type) {
  return `<span class="badge badge-outline">${escapeHtml(typeLabel(type))}</span>`;
}

function opBadge(type) {
  const map = {
    buy: 'badge-long', sell: 'badge-short', dividend: 'badge-neutral', coupon: 'badge-neutral',
    fee: 'badge-outline', tax: 'badge-outline', amortization: 'badge-outline', other: 'badge-outline',
  };
  return `<span class="badge ${map[type] || 'badge-outline'}">${escapeHtml(opLabel(type))}</span>`;
}

function monthLabel(key) {
  const m = Number(String(key).slice(5, 7));
  return MONTHS_SHORT[m - 1] || key;
}

function kpi({ label, value, sub, accent = false, tone = '', iconName = '' }) {
  return `<div class="kpi ${accent ? 'accent' : ''}">
    <div class="kpi-label">${iconName ? icon(iconName) : ''}${escapeHtml(label)}</div>
    <div class="kpi-value ${tone}">${value}</div>
    <div class="kpi-sub">${sub}</div>
  </div>`;
}

// ---------- Обзор ----------
function renderOverview(root) {
  const c = store.currency;
  const p = store.portfolio();
  if (!store.assets.length && !store.operations.length) {
    root.innerHTML = `<div class="card" style="margin-top:4px">${emptyState({
      iconName: 'wallet',
      title: 'Портфель пока пуст',
      text: 'Добавьте бумаги MOEX и операции: покупки, продажи, дивиденды и купоны. Сервис посчитает стоимость, доходность и XIRR.',
      action: `<div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center">
        <button class="btn btn-primary" data-empty-asset>${icon('plus')} Добавить актив</button>
        <button class="btn" data-empty-op>${icon('plus')} Добавить операцию</button>
      </div>`,
    })}</div>`;
    root.querySelector('[data-empty-asset]').addEventListener('click', () => openAssetForm());
    root.querySelector('[data-empty-op]').addEventListener('click', () => openOperationForm());
    return;
  }

  const positions = p.positions.filter((r) => r.qty !== 0);
  const top = positions.slice(0, 10);
  const cType = p.allocationByType;
  const cSector = p.allocationBySector.slice(0, 6);
  const maxSector = Math.max(1, ...cSector.map((s) => s.value));
  const incomeItems = p.incomeByMonth.slice(-8).map((m) => ({ label: monthLabel(m.month), value: m.total, title: m.month }));
  const recent = [...store.accountOperations]
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || Number(b.id) - Number(a.id))
    .slice(0, 8);
  const futures = p.futuresNet;

  const posRows = top.map((r) => `<tr class="clickable" data-asset-id="${r.asset.id}" title="Изменить актив">
    <td><span class="sym">${escapeHtml(r.symbol)}</span><span class="sub" style="display:block;margin-left:0">${escapeHtml(r.name || '')}</span></td>
    <td>${typeBadge(r.type)}</td>
    <td class="num">${numTrim(r.qty)}</td>
    <td class="num">${money(r.avg, c, { decimals: 2 })}</td>
    <td class="num">${money(r.price, c, { decimals: 2 })}${r.priceMissing ? ' <span class="badge badge-outline" title="Цена не задана — взята средняя">нет цены</span>' : ''}</td>
    <td class="num">${money(r.marketValue, c)}</td>
    <td class="num"><div class="pf-weight"><div class="bar-track"><div class="bar-fill" style="width:${Math.max(2, r.weight * 100).toFixed(1)}%"></div></div><span>${pct(r.weight, 1)}</span></div></td>
    <td class="num ${cls(r.unrealized)}">${signedMoney(r.unrealized, c)}</td>
    <td class="num ${r.income ? 'pos' : 'muted'}">${r.income ? signedMoney(r.income, c) : '—'}</td>
  </tr>`).join('');

  const opRows = recent.map((op) => `<tr class="clickable" data-op-id="${op.id}">
    <td class="date-cell"><span>${fmtDate(op.date)}</span></td>
    <td>${opBadge(op.type)}</td>
    <td><span class="sym">${escapeHtml(store.asset(op.asset_id)?.symbol || '—')}</span></td>
    <td class="num">${op.qty ? numTrim(op.qty) : '—'}</td>
    <td class="num">${op.price ? money(op.price, c, { decimals: 2 }) : '—'}</td>
    <td class="num">${op.qty && op.price ? money(op.qty * op.price, c) : (op.amount ? money(op.amount, c) : '—')}</td>
    <td class="muted truncate" style="max-width:180px">${escapeHtml(op.note || '')}</td>
  </tr>`).join('');

  const incomeLabel = incomeItems.length ? '' : '<div class="chart-empty">Дивидендов и купонов пока нет</div>';

  root.innerHTML = `
    <div class="kpis">
      ${kpi({
        label: 'Стоимость портфеля', accent: true, iconName: 'wallet',
        value: money(p.totalValue, c),
        sub: `${money(p.marketValue, c, { compact: true })} в бумагах · ${money(p.cash, c, { compact: true })} деньгами`,
      })}
      ${kpi({
        label: 'Прибыль', tone: cls(p.profit),
        value: signedMoney(p.profit, c),
        sub: `${p.returnPct === null ? '—' : signedPct(p.returnPct * 100)} от ${money(p.netInvested, c, { compact: true })}`,
      })}
      ${kpi({
        label: 'XIRR', tone: p.xirr === null ? '' : cls(p.xirr),
        value: p.xirr === null ? '—' : signedPct(p.xirr * 100),
        sub: 'годовая доходность с учётом дат',
      })}
      ${kpi({
        label: 'Доход', tone: p.income ? 'pos' : '',
        value: money(p.income, c),
        sub: `${p.incomeByMonth.length} ${plural(p.incomeByMonth.length, 'месяц', 'месяца', 'месяцев')} с выплатами`,
      })}
      ${kpi({
        label: 'Реализовано',
        value: signedMoney(p.realized, c, { decimals: 0 }),
        tone: cls(p.realized),
        sub: `нереализовано ${signedMoney(p.unrealized, c, { compact: true })} · фьючерсы ${signedMoney(futures, c, { compact: true })}`,
      })}
      ${kpi({
        label: 'Издержки',
        value: money(p.fees + p.taxes, c),
        sub: `комиссии ${money(p.fees, c, { compact: true })} · налоги ${money(p.taxes, c, { compact: true })}`,
      })}
    </div>

    <div class="grid">
      <div class="card span-5">
        <div class="card-head">
          <div><h3 class="card-title">Структура</h3><p class="card-sub">По типам бумаг</p></div>
        </div>
        <div class="card-body">
          <div class="donut-wrap">
            <div id="pfDonut"></div>
            <div class="donut-legend">
              ${cType.map((t) => `<div class="row">
                <span class="sq" style="background:${TYPE_COLORS[t.key] || 'var(--muted-2)'}"></span>
                <span>${escapeHtml(typeLabel(t.key))}</span>
                <b style="margin-left:auto">${pct(t.pct, 1)}</b>
              </div>`).join('') || '<span class="muted">Нет позиций</span>'}
            </div>
          </div>
        </div>
      </div>

      <div class="card span-7">
        <div class="card-head">
          <div><h3 class="card-title">По секторам</h3><p class="card-sub">${cSector.length} ${plural(cSector.length, 'сектор', 'сектора', 'секторов')} в портфеле</p></div>
        </div>
        <div class="card-body">
          ${cSector.length ? `<div class="bars pf-sector">${cSector.map((s) => `
            <div class="bar-row">
              <div class="bar-label">${escapeHtml(s.key)}</div>
              <div class="bar-track" title="${escapeAttr(`${s.key}: ${money(s.value, c)}`)}"><div class="bar-fill" style="width:${Math.max(3, (s.value / maxSector) * 100).toFixed(1)}%"></div></div>
              <div class="bar-val">${money(s.value, c, { compact: true })} <span class="muted">${pct(s.pct, 0)}</span></div>
            </div>`).join('')}</div>` : '<div class="chart-empty">Нет позиций</div>'}
        </div>
      </div>

      <div class="card span-12">
        <div class="card-head">
          <div><h3 class="card-title">Позиции <span class="badge badge-outline">${positions.length}</span></h3><p class="card-sub">Нажмите на строку, чтобы обновить цену или параметры актива</p></div>
          <div class="card-actions"><a class="btn-link" href="#/portfolio/assets">Все активы ${icon('arrow-right')}</a></div>
        </div>
        <div class="card-body flush">
          ${positions.length ? `<div class="table-wrap"><table class="tbl">
            <thead><tr><th>Актив</th><th>Тип</th><th class="num">Кол-во</th><th class="num">Средняя</th><th class="num">Цена</th><th class="num">Стоимость</th><th class="num">Доля</th><th class="num">P&amp;L</th><th class="num">Доход</th></tr></thead>
            <tbody>${posRows}</tbody>
          </table></div>` : '<div class="chart-empty">Позиций пока нет — начните с покупки</div>'}
        </div>
      </div>

      <div class="card span-7">
        <div class="card-head">
          <div><h3 class="card-title">Доход по месяцам</h3><p class="card-sub">Дивиденды и купоны</p></div>
        </div>
        <div class="card-body">
          ${incomeItems.length ? '<div id="pfIncome" class="chart-wrap" style="padding:0"></div>' : incomeLabel}
        </div>
      </div>

      <div class="card span-5">
        <div class="card-head">
          <div><h3 class="card-title">Итоги</h3><p class="card-sub">Куда вложены деньги</p></div>
        </div>
        <div class="card-body tight">
          <div class="sum-list">
            <div class="sum-row"><span class="sum-key">Свободные деньги</span><span class="sum-val">${money(p.cash, c)}</span></div>
            <div class="sum-row"><span class="sum-key">Рыночная стоимость</span><span class="sum-val">${money(p.marketValue, c)}</span></div>
            <div class="sum-row"><span class="sum-key">Стоимость портфеля</span><span class="sum-val">${money(p.totalValue, c)}</span></div>
            <div class="sum-row"><span class="sum-key">Вложено</span><span class="sum-val">${money(p.netInvested, c)}</span></div>
            <div class="sum-row"><span class="sum-key">Реализованный результат</span><span class="sum-val ${cls(p.realized)}">${signedMoney(p.realized, c)}</span></div>
            <div class="sum-row"><span class="sum-key">Нереализованный</span><span class="sum-val ${cls(p.unrealized)}">${signedMoney(p.unrealized, c)}</span></div>
            <div class="sum-row"><span class="sum-key">Дивиденды и купоны</span><span class="sum-val pos">${money(p.income, c)}</span></div>
            <div class="sum-row"><span class="sum-key">Фьючерсные сделки</span><span class="sum-val ${cls(futures)}">${signedMoney(futures, c)}</span></div>
            <div class="sum-row"><span class="sum-key">Комиссии и налоги</span><span class="sum-val ${p.fees + p.taxes ? 'neg' : 'muted'}">${p.fees + p.taxes ? `−${money(p.fees + p.taxes, c)}` : money(0, c)}</span></div>
          </div>
        </div>
      </div>

      <div class="card span-12">
        <div class="card-head">
          <div><h3 class="card-title">Последние операции</h3><p class="card-sub">Покупки, продажи и выплаты</p></div>
          <div class="card-actions"><a class="btn-link" href="#/portfolio/operations">Все операции ${icon('arrow-right')}</a></div>
        </div>
        <div class="card-body flush">
          ${recent.length ? `<div class="table-wrap"><table class="tbl">
            <thead><tr><th>Дата</th><th>Тип</th><th>Актив</th><th class="num">Кол-во</th><th class="num">Цена</th><th class="num">Сумма</th><th>Заметка</th></tr></thead>
            <tbody>${opRows}</tbody>
          </table></div>` : '<div class="chart-empty">Операций пока нет</div>'}
        </div>
      </div>
    </div>`;

  if (cType.length) {
    const thousands = p.marketValue / 1000;
    const center = p.marketValue >= 10000
      ? `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(thousands)}`
      : `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(thousands)}`;
    donut(root.querySelector('#pfDonut'), cType.map((t) => ({ value: t.value, color: TYPE_COLORS[t.key] || 'var(--muted-2)' })), {
      size: 132, thickness: 15, centerTop: center, centerBottom: 'тыс. ₽ в бумагах',
    });
  } else {
    const holder = root.querySelector('#pfDonut');
    if (holder) holder.innerHTML = '<div class="chart-empty" style="padding:20px">Нет данных</div>';
  }
  if (incomeItems.length) {
    columnChart(root.querySelector('#pfIncome'), incomeItems, { currency: c, height: 190 });
  }

  root.querySelectorAll('[data-asset-id]').forEach((row) => {
    row.addEventListener('click', () => {
      const asset = store.asset(Number(row.dataset.assetId));
      if (asset) openAssetForm(asset);
    });
  });
  root.querySelectorAll('[data-op-id]').forEach((row) => {
    row.addEventListener('click', () => {
      const op = store.operations.find((o) => o.id === Number(row.dataset.opId));
      if (op) openOperationForm(op);
    });
  });
}

// ---------- Операции ----------
function renderOperations(root) {
  const c = store.currency;
  const ops = [...store.accountOperations]
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || Number(b.id) - Number(a.id));
  const filters = [['all', 'Все'], ['buy', 'Покупки'], ['sell', 'Продажи'], ['dividend', 'Дивиденды'], ['coupon', 'Купоны'], ['other', 'Прочее']];
  const filter = view.opFilter;
  const filtered = filter === 'all' ? ops
    : filter === 'other' ? ops.filter((o) => !['buy', 'sell', 'dividend', 'coupon'].includes(o.type))
      : ops.filter((o) => o.type === filter);
  const totalIn = filtered.filter((o) => o.type === 'buy').reduce((s, o) => s + o.qty * o.price + Number(o.fees || 0), 0);
  const totalOut = filtered.filter((o) => o.type === 'sell').reduce((s, o) => s + o.qty * o.price - Number(o.fees || 0), 0);
  const totalIncome = filtered.filter((o) => o.type === 'dividend' || o.type === 'coupon').reduce((s, o) => s + Number(o.amount), 0);

  const rows = filtered.map((op) => {
    const asset = store.asset(op.asset_id);
    return `<tr class="clickable" data-op-id="${op.id}">
      <td class="date-cell"><span>${fmtDate(op.date)}</span></td>
      <td>${opBadge(op.type)}</td>
      <td><span class="sym">${escapeHtml(asset?.symbol || '—')}</span>${asset?.name ? `<span class="sub" style="display:block">${escapeHtml(asset.name)}</span>` : ''}</td>
      <td class="num">${op.qty ? numTrim(op.qty) : '—'}</td>
      <td class="num">${op.price ? money(op.price, c, { decimals: 2 }) : '—'}</td>
      <td class="num">${op.qty && op.price ? money(op.qty * op.price, c) : '—'}</td>
      <td class="num">${Number(op.fees) ? money(op.fees, c, { decimals: 2 }) : '—'}</td>
      <td class="num ${op.type === 'buy' ? 'neg' : op.type === 'sell' || op.type === 'dividend' || op.type === 'coupon' ? 'pos' : ''}">
        ${op.type === 'buy' ? `−${money(op.qty * op.price + Number(op.fees || 0), c)}`
          : op.type === 'sell' ? `+${money(op.qty * op.price - Number(op.fees || 0), c)}`
            : Number(op.amount) ? `+${money(op.amount, c)}` : '—'}
      </td>
      <td class="muted truncate" style="max-width:200px">${escapeHtml(op.note || '')}</td>
    </tr>`;
  }).join('');

  root.innerHTML = `
    <div class="card">
      <div class="card-head">
        <div><h3 class="card-title">Операции <span class="badge badge-outline">${filtered.length}</span></h3><p class="card-sub">Журнал покупок, продаж, дивидендов и купонов</p></div>
        <div class="card-actions"><button class="btn btn-sm btn-primary" data-add-op>${icon('plus')} Операция</button></div>
      </div>
      <div class="card-body" style="padding-bottom:8px">
        <div class="chips">
          ${filters.map(([key, label]) => `<button class="chip ${filter === key ? 'active' : ''}" data-filter="${key}">${label}</button>`).join('')}
        </div>
        <div class="inline-stats" style="margin-top:12px">
          <div class="inline-stat"><div class="k">Куплено</div><div class="v">${money(totalIn, c)}</div></div>
          <div class="inline-stat"><div class="k">Продано</div><div class="v">${money(totalOut, c)}</div></div>
          <div class="inline-stat"><div class="k">Доход</div><div class="v pos">${money(totalIncome, c)}</div></div>
        </div>
      </div>
      <div class="card-body flush">
        ${filtered.length ? `<div class="table-wrap"><table class="tbl">
          <thead><tr><th>Дата</th><th>Тип</th><th>Актив</th><th class="num">Кол-во</th><th class="num">Цена</th><th class="num">Сумма</th><th class="num">Комиссия</th><th class="num">Деньги</th><th>Заметка</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>` : `<div class="empty" style="padding:40px 20px">
          <div class="empty-icon">${icon('trades')}</div>
          <div class="empty-title">Операций пока нет</div>
          <div class="empty-text">Добавьте покупку или выплату — портфель посчитается автоматически.</div>
          <button class="btn btn-primary" data-add-op>${icon('plus')} Добавить операцию</button>
        </div>`}
      </div>
    </div>`;

  root.querySelectorAll('[data-add-op]').forEach((b) => b.addEventListener('click', () => openOperationForm()));
  root.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => {
    view.opFilter = b.dataset.filter;
    renderOperations(root);
  }));
  root.querySelectorAll('[data-op-id]').forEach((row) => {
    row.addEventListener('click', () => {
      const op = store.operations.find((o) => o.id === Number(row.dataset.opId));
      if (op) openOperationForm(op);
    });
  });
}

// ---------- Активы ----------
function renderAssets(root) {
  const c = store.currency;
  const p = store.portfolio();
  const byAsset = new Map(p.positions.map((r) => [Number(r.asset.id), r]));
  const rows = [...store.assets].sort((a, b) => {
    const qa = byAsset.get(Number(a.id))?.marketValue || 0;
    const qb = byAsset.get(Number(b.id))?.marketValue || 0;
    return qb - qa || a.symbol.localeCompare(b.symbol);
  });

  const html = rows.map((a) => {
    const pos = byAsset.get(Number(a.id));
    const bond = a.type === 'bond';
    return `<tr class="clickable" data-asset-id="${a.id}">
      <td><span class="sym">${escapeHtml(a.symbol)}</span><span class="sub" style="display:block">${escapeHtml(a.name || '')}</span></td>
      <td>${typeBadge(a.type)}</td>
      <td class="muted">${escapeHtml(a.sector || '—')}</td>
      <td class="muted">${bond && a.maturity_date ? fmtDate(a.maturity_date) : '—'}</td>
      <td class="muted">${bond && a.coupon_rate ? `${num(a.coupon_rate, 2)}%` : '—'}</td>
      <td class="num">${a.current_price ? money(a.current_price, a.currency || c, { decimals: 2 }) : '<span class="muted">—</span>'}</td>
      <td class="num">${pos ? numTrim(pos.qty) : '—'}</td>
      <td class="num">${pos ? money(pos.marketValue, c) : '—'}</td>
      <td class="num ${pos ? cls(pos.unrealized) : ''}">${pos ? signedMoney(pos.unrealized, c) : '—'}</td>
      <td class="muted">${a.price_date ? fmtDateShort(a.price_date) : '—'}</td>
    </tr>`;
  }).join('');

  root.innerHTML = `
    <div class="card">
      <div class="card-head">
        <div><h3 class="card-title">Активы <span class="badge badge-outline">${rows.length}</span></h3><p class="card-sub">Справочник бумаг MOEX и текущие цены</p></div>
        <div class="card-actions"><button class="btn btn-sm btn-primary" data-add-asset>${icon('plus')} Актив</button></div>
      </div>
      <div class="card-body flush">
        ${rows.length ? `<div class="table-wrap"><table class="tbl">
          <thead><tr><th>Актив</th><th>Тип</th><th>Сектор</th><th>Погашение</th><th>Купон</th><th class="num">Цена</th><th class="num">Кол-во</th><th class="num">Стоимость</th><th class="num">P&amp;L</th><th>Цена от</th></tr></thead>
          <tbody>${html}</tbody>
        </table></div>` : `<div class="empty" style="padding:40px 20px">
          <div class="empty-icon">${icon('layers')}</div>
          <div class="empty-title">Справочник пуст</div>
          <div class="empty-text">Добавьте акции, облигации или фонды — тикеры MOEX, цены вводите вручную.</div>
          <button class="btn btn-primary" data-add-asset>${icon('plus')} Добавить актив</button>
        </div>`}
      </div>
    </div>
    <p class="small muted" style="margin:10px 2px 0">Котировки вводятся вручную: обновляйте цену и дату в карточке актива. Автозагрузка с MOEX ISS запланирована в следующей версии.</p>`;

  root.querySelectorAll('[data-add-asset]').forEach((b) => b.addEventListener('click', () => openAssetForm()));
  root.querySelectorAll('[data-asset-id]').forEach((row) => {
    row.addEventListener('click', () => {
      const asset = store.asset(Number(row.dataset.assetId));
      if (asset) openAssetForm(asset);
    });
  });
}

export function render(root) {
  if (!store.account) {
    root.innerHTML = emptyState({
      iconName: 'wallet',
      title: 'Нет торгового счёта',
      text: 'Создайте счёт, чтобы вести портфель и журнал сделок.',
      action: `<a class="btn btn-primary" href="#/settings">${icon('settings')} Перейти в настройки</a>`,
    });
    return;
  }
  const tab = currentTab();
  root.innerHTML = `${tabsHtml(tab)}<div id="pfBody"></div>`;
  bindTabs(root);
  const body = root.querySelector('#pfBody');
  if (!store.portfolioReady) {
    body.innerHTML = migrationCard();
    return;
  }
  if (tab === 'operations') renderOperations(body);
  else if (tab === 'assets') renderAssets(body);
  else renderOverview(body);
}
