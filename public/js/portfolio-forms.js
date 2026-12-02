// Формы портфеля: операции (покупка, продажа, дивиденды, купоны) и активы MOEX.
import { store } from './store.js';
import { api } from './api.js';
import { openModal, confirmDialog, toast, icon } from './components.js';
import { money, isoDay, escapeAttr, escapeHtml, cls, fmtDate } from './format.js';
import { ASSET_TYPES, OP_TYPES } from './portfolio.js';

const sortedAssets = () => [...store.assets].sort((a, b) => a.symbol.localeCompare(b.symbol));

const typeLabel = (type) => OP_TYPES[type] || type;

export function openOperationForm(op = null, { type = 'buy', assetId = null, date = null } = {}) {
  const isEdit = !!op;
  const account = store.account;
  if (!account) { toast('Сначала создайте счёт в настройках', 'error'); return; }

  const formId = `opf${Date.now()}`;
  const currentType = String(op?.type || type);
  const currentAsset = op?.asset_id ? String(op.asset_id) : (assetId ? String(assetId) : (store.assets[0]?.id ? String(store.assets[0].id) : '__new'));
  const body = `<form id="${formId}" class="form-grid" novalidate autocomplete="off">
    <div class="form-section">Операция</div>
    <div class="field">
      <label for="${formId}-type">Тип <span class="req">*</span></label>
      <select class="input" id="${formId}-type" name="type">
        ${Object.entries(OP_TYPES).map(([k, v]) => `<option value="${k}" ${currentType === k ? 'selected' : ''}>${v}</option>`).join('')}
      </select>
      <div class="field-hint" id="${formId}-type-hint"></div>
    </div>
    <div class="field">
      <label for="${formId}-date">Дата <span class="req">*</span></label>
      <input class="input" id="${formId}-date" name="date" type="date" value="${escapeAttr(op?.date?.slice(0, 10) || date || isoDay(new Date()))}">
      <div class="field-hint">Дата зачисления денег или исполнения сделки.</div>
    </div>
    <div class="field full">
      <label for="${formId}-asset">Актив <span class="req" data-req-asset>*</span></label>
      <select class="input" id="${formId}-asset" name="asset">
        <option value="" ${currentAsset === '' ? 'selected' : ''}>— без актива —</option>
        ${sortedAssets().map((a) => `<option value="${a.id}" ${currentAsset === String(a.id) ? 'selected' : ''}>${escapeHtml(a.symbol)} — ${escapeHtml(a.name || ASSET_TYPES[a.type] || '')}</option>`).join('')}
        <option value="__new" ${currentAsset === '__new' ? 'selected' : ''}>＋ Новый актив…</option>
      </select>
      <div class="field-hint">Для комиссий и налогов актив можно не указывать.</div>
    </div>

    <div class="field full hidden" id="${formId}-new-asset">
      <div class="new-asset-grid">
        <div class="field">
          <label for="${formId}-na-symbol">Тикер <span class="req">*</span></label>
          <input class="input" id="${formId}-na-symbol" name="na_symbol" placeholder="SBER" maxlength="24">
        </div>
        <div class="field">
          <label for="${formId}-na-name">Название</label>
          <input class="input" id="${formId}-na-name" name="na_name" placeholder="Сбербанк">
        </div>
        <div class="field">
          <label for="${formId}-na-type">Тип</label>
          <select class="input" id="${formId}-na-type" name="na_type">
            ${Object.entries(ASSET_TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
          </select>
        </div>
      </div>
    </div>

    <div class="form-section" data-section="trade">Сделка</div>
    <div class="field" data-field="qty">
      <label for="${formId}-qty">Количество <span class="req" data-req-qty>*</span></label>
      <input class="input" id="${formId}-qty" name="qty" type="number" min="0" step="any" value="${op?.qty || ''}" inputmode="decimal" placeholder="10">
    </div>
    <div class="field" data-field="price">
      <label for="${formId}-price">Цена за единицу <span class="req" data-req-price>*</span></label>
      <div class="input-group">
        <input class="input" id="${formId}-price" name="price" type="number" min="0" step="any" value="${op?.price || ''}" inputmode="decimal" placeholder="0,00">
        <span class="suffix">₽</span>
      </div>
    </div>

    <div class="field" data-field="amount">
      <label for="${formId}-amount">Сумма <span class="req" data-req-amount>*</span></label>
      <div class="input-group">
        <input class="input" id="${formId}-amount" name="amount" type="number" min="0" step="0.01" value="${op?.amount || ''}" inputmode="decimal" placeholder="0,00">
        <span class="suffix">₽</span>
      </div>
      <div class="field-hint">Сумма к зачислению до вычета комиссии.</div>
    </div>
    <div class="field" data-field="fees">
      <label for="${formId}-fees">Комиссия</label>
      <div class="input-group">
        <input class="input" id="${formId}-fees" name="fees" type="number" min="0" step="0.01" value="${op?.fees ?? 0}" inputmode="decimal">
        <span class="suffix">₽</span>
      </div>
    </div>

    <div class="field full">
      <label for="${formId}-note">Заметка</label>
      <input class="input" id="${formId}-note" name="note" value="${escapeAttr(op?.note || '')}" placeholder="Дивиденды за 2025 год, докупка на откате…">
    </div>

    <div class="preview-box" id="${formId}-preview">
      <div class="preview-item"><div class="k" data-pv="k1">Сумма сделки</div><div class="v" data-pv="v1">—</div></div>
      <div class="preview-item"><div class="k">Комиссия</div><div class="v" data-pv="v2">—</div></div>
      <div class="preview-item"><div class="k" data-pv="k3">Движение денег</div><div class="v" data-pv="v3">—</div></div>
    </div>
    <div class="errors hidden" id="${formId}-errors"></div>
  </form>`;

  const modal = openModal({
    title: isEdit ? `Операция #${op.id} · ${typeLabel(op.type)}` : 'Новая операция',
    sub: `Счёт: ${escapeHtml(account.name)} · ${escapeHtml(account.currency || 'RUB')}`,
    body,
    size: 'wide',
    footer: `${isEdit ? `<button type="button" class="btn btn-sm btn-danger" data-del>${icon('trash')} Удалить</button>` : '<span class="small muted">Ctrl + Enter — сохранить</span>'}
      <div class="right">
        <button type="button" class="btn" data-cancel>Отмена</button>
        <button type="submit" class="btn btn-primary" form="${formId}">${isEdit ? 'Сохранить' : 'Добавить операцию'}</button>
      </div>`,
  });

  const form = modal.overlay.querySelector(`#${formId}`);
  const errorsEl = form.querySelector(`#${formId}-errors`);
  const typeEl = form.querySelector('[name=type]');
  const assetEl = form.querySelector('[name=asset]');
  const newAssetEl = form.querySelector(`#${formId}-new-asset`);
  const qtyEl = form.querySelector('[name=qty]');
  const priceEl = form.querySelector('[name=price]');
  const amountEl = form.querySelector('[name=amount]');
  const feesEl = form.querySelector('[name=fees]');
  const previewEl = form.querySelector(`#${formId}-preview`);

  function layout() {
    const type = typeEl.value;
    const isTrade = type === 'buy' || type === 'sell';
    form.querySelector('[data-section=trade]').classList.toggle('hidden', !isTrade);
    form.querySelector('[data-field=qty]').classList.toggle('hidden', !isTrade);
    form.querySelector('[data-field=price]').classList.toggle('hidden', !isTrade);
    form.querySelector('[data-field=fees]').classList.toggle('hidden', !isTrade);
    form.querySelector('[data-field=amount]').classList.toggle('hidden', isTrade);
    form.querySelector('[data-req-qty]').classList.toggle('hidden', !isTrade);
    form.querySelector('[data-req-price]').classList.toggle('hidden', !isTrade);
    form.querySelector('[data-req-amount]').classList.toggle('hidden', isTrade);
    form.querySelector('[data-req-asset]').classList.toggle('hidden', !['buy', 'sell', 'dividend', 'coupon'].includes(type));
    newAssetEl.classList.toggle('hidden', assetEl.value !== '__new');
    const hints = {
      buy: 'Покупка: списываем сумму и комиссию, количество попадает в позицию.',
      sell: 'Продажа: зачисляем сумму за вычетом комиссии, себестоимость списывается по средней.',
      dividend: 'Дивиденды: сумма зачисляется на счёт и увеличивает доходность.',
      coupon: 'Купон по облигации: сумма зачисляется на счёт.',
      fee: 'Комиссия брокера или биржи без привязки к сделке.',
      tax: 'Удержанный налог.',
      amortization: 'Амортизация или погашение части номинала облигации.',
      other: 'Прочее зачисление на счёт.',
    };
    form.querySelector(`#${formId}-type-hint`).textContent = hints[type] || '';
    updatePreview();
  }

  function read() {
    const val = (name) => {
      const el = form.querySelector(`[name=${name}]`);
      if (!el || el.value === '') return null;
      const n = Number(el.value);
      return Number.isFinite(n) ? n : null;
    };
    return {
      type: typeEl.value,
      date: form.querySelector('[name=date]').value,
      assetId: assetEl.value === '__new' ? null : Number(assetEl.value) || null,
      newSymbol: form.querySelector('[name=na_symbol]').value.trim().toUpperCase(),
      newName: form.querySelector('[name=na_name]').value.trim(),
      newType: form.querySelector('[name=na_type]').value,
      qty: val('qty'),
      price: val('price'),
      amount: val('amount'),
      fees: val('fees') || 0,
      note: form.querySelector('[name=note]').value.trim(),
    };
  }

  function updatePreview() {
    const d = read();
    const isTrade = d.type === 'buy' || d.type === 'sell';
    const gross = isTrade ? (d.qty || 0) * (d.price || 0) : (d.amount || 0);
    const k1 = previewEl.querySelector('[data-pv=k1]');
    const v1 = previewEl.querySelector('[data-pv=v1]');
    const v2 = previewEl.querySelector('[data-pv=v2]');
    const k3 = previewEl.querySelector('[data-pv=k3]');
    const v3 = previewEl.querySelector('[data-pv=v3]');
    k1.textContent = isTrade ? 'Сумма сделки' : 'Сумма';
    v1.textContent = gross ? money(gross, account.currency || 'RUB', { decimals: 2 }) : '—';
    v2.textContent = d.fees ? money(d.fees, account.currency || 'RUB', { decimals: 2 }) : money(0, account.currency || 'RUB');
    let delta = 0;
    let label = 'Движение денег';
    if (d.type === 'buy') { delta = -(gross + d.fees); label = 'Списание'; }
    else if (d.type === 'sell') { delta = gross - d.fees; label = 'Зачисление'; }
    else if (d.type === 'fee' || d.type === 'tax') { delta = -Math.abs(gross || d.fees); label = 'Списание'; }
    else { delta = gross; label = 'Зачисление'; }
    k3.textContent = label;
    v3.textContent = delta ? `${delta > 0 ? '+' : '−'}${money(Math.abs(delta), account.currency || 'RUB', { decimals: 2 })}` : '—';
    v3.className = `v ${cls(delta)}`;
  }

  function setError(list) {
    if (!list.length) { errorsEl.classList.add('hidden'); errorsEl.innerHTML = ''; return; }
    errorsEl.innerHTML = `<ul>${list.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>`;
    errorsEl.classList.remove('hidden');
    errorsEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function validate(d) {
    const errors = [];
    if (!d.date) errors.push('Укажите дату');
    const needsAsset = ['buy', 'sell', 'dividend', 'coupon'].includes(d.type);
    if (needsAsset && !d.assetId && !(assetEl.value === '__new' && d.newSymbol)) errors.push('Выберите актив');
    if (assetEl.value === '__new' && !d.newSymbol) errors.push('Укажите тикер нового актива');
    if (assetEl.value === '__new' && d.newSymbol && !/^[A-Z0-9._-]{1,24}$/.test(d.newSymbol)) errors.push('Некорректный тикер');
    if (d.type === 'buy' || d.type === 'sell') {
      if (!(d.qty > 0)) errors.push('Количество должно быть больше нуля');
      if (!(d.price > 0)) errors.push('Укажите цену');
    } else if (!(d.amount > 0)) {
      errors.push(d.type === 'fee' || d.type === 'tax' ? 'Укажите сумму' : 'Укажите сумму дохода');
    }
    return errors;
  }

  async function ensureAsset(d) {
    if (assetEl.value !== '__new') return d.assetId;
    const created = await api.create('assets', {
      symbol: d.newSymbol,
      name: d.newName || d.newSymbol,
      type: d.newType,
      currency: account.currency || 'RUB',
      current_price: d.type === 'buy' && d.price > 0 ? d.price : null,
      price_date: d.type === 'buy' ? d.date : null,
    });
    return created?.id || null;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = read();
    const errors = validate(d);
    setError(errors);
    if (errors.length) return;
    const submitBtn = modal.overlay.querySelector(`[form="${formId}"]`);
    submitBtn.disabled = true;
    try {
      const assetId = await ensureAsset(d);
      const isTrade = d.type === 'buy' || d.type === 'sell';
      const amount = isTrade ? (d.qty || 0) * (d.price || 0) : (d.amount || 0);
      const payload = {
        account_id: op?.account_id || account.id,
        asset_id: assetId || null,
        type: d.type,
        date: d.date,
        qty: isTrade ? d.qty : 0,
        price: isTrade ? d.price : 0,
        amount,
        fees: isTrade ? (d.fees || 0) : 0,
        currency: account.currency || 'RUB',
        note: d.note,
      };
      if (isEdit) await api.update('operations', op.id, payload);
      else await api.create('operations', payload);
      modal.close();
      toast(isEdit ? 'Операция обновлена' : 'Операция добавлена', 'success');
      window.dispatchEvent(new Event('data:changed'));
    } catch (err) {
      setError([err.message]);
      toast(err.message, 'error');
    } finally {
      submitBtn.disabled = false;
    }
  });

  typeEl.addEventListener('change', layout);
  assetEl.addEventListener('change', () => newAssetEl.classList.toggle('hidden', assetEl.value !== '__new'));
  form.querySelectorAll('input, select').forEach((el) => el.addEventListener('input', updatePreview));

  form.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); form.requestSubmit(); }
  });
  modal.overlay.querySelector('[data-cancel]').addEventListener('click', () => modal.close());

  const delBtn = modal.overlay.querySelector('[data-del]');
  if (delBtn) {
    delBtn.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Удалить операцию?',
        text: `${typeLabel(op.type)} от ${fmtDate(op.date)} будет удалена без возможности восстановления.`,
        confirmText: 'Удалить',
      });
      if (!ok) return;
      try {
        await api.remove('operations', op.id);
        modal.close();
        toast('Операция удалена', 'success');
        window.dispatchEvent(new Event('data:changed'));
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  layout();
}

export function openAssetForm(asset = null) {
  const isEdit = !!asset;
  const formId = `asf${Date.now()}`;
  const type = asset?.type || 'stock';
  const body = `<form id="${formId}" class="form-grid" novalidate autocomplete="off">
    <div class="form-section">Бумага</div>
    <div class="field">
      <label for="${formId}-symbol">Тикер MOEX <span class="req">*</span></label>
      <input class="input" id="${formId}-symbol" name="symbol" value="${escapeAttr(asset?.symbol || '')}" placeholder="SBER" maxlength="24" ${isEdit ? 'readonly' : ''}>
      <div class="field-hint">Например SBER, GAZP, SU26238RMFS4, TMOS.</div>
    </div>
    <div class="field">
      <label for="${formId}-name">Название</label>
      <input class="input" id="${formId}-name" name="name" value="${escapeAttr(asset?.name || '')}" placeholder="Сбербанк">
    </div>
    <div class="field">
      <label for="${formId}-type">Тип актива</label>
      <select class="input" id="${formId}-type" name="type">
        ${Object.entries(ASSET_TYPES).map(([k, v]) => `<option value="${k}" ${type === k ? 'selected' : ''}>${v}</option>`).join('')}
      </select>
    </div>
    <div class="field">
      <label for="${formId}-sector">Сектор</label>
      <input class="input" id="${formId}-sector" name="sector" value="${escapeAttr(asset?.sector || '')}" placeholder="Финансы" list="${formId}-sectors">
      <datalist id="${formId}-sectors">
        ${['Финансы', 'Нефть и газ', 'Металлы', 'Телеком', 'Технологии', 'Облигации', 'Фонды', 'Потребительский', 'Энергетика', 'Другое']
          .map((s) => `<option value="${s}"></option>`).join('')}
      </datalist>
    </div>
    <div class="field">
      <label for="${formId}-issuer">Эмитент</label>
      <input class="input" id="${formId}-issuer" name="issuer" value="${escapeAttr(asset?.issuer || '')}" placeholder="Сбербанк">
    </div>
    <div class="field">
      <label for="${formId}-currency">Валюта</label>
      <select class="input" id="${formId}-currency" name="currency">
        ${['RUB', 'USD', 'EUR', 'CNY'].map((c) => `<option value="${c}" ${(asset?.currency || 'RUB') === c ? 'selected' : ''}>${c}</option>`).join('')}
      </select>
    </div>

    <div class="form-section" data-section="bond">Параметры облигации</div>
    <div class="field" data-field="face">
      <label for="${formId}-face">Номинал</label>
      <div class="input-group">
        <input class="input" id="${formId}-face" name="face_value" type="number" min="0" step="0.01" value="${asset?.face_value ?? ''}" inputmode="decimal" placeholder="1000">
        <span class="suffix">₽</span>
      </div>
    </div>
    <div class="field" data-field="coupon">
      <label for="${formId}-coupon">Ставка купона, % годовых</label>
      <input class="input" id="${formId}-coupon" name="coupon_rate" type="number" min="0" step="0.01" value="${asset?.coupon_rate ?? ''}" inputmode="decimal" placeholder="7,1">
    </div>
    <div class="field" data-field="maturity">
      <label for="${formId}-maturity">Дата погашения</label>
      <input class="input" id="${formId}-maturity" name="maturity_date" type="date" value="${escapeAttr(asset?.maturity_date?.slice(0, 10) || '')}">
    </div>

    <div class="form-section">Текущая цена</div>
    <div class="field">
      <label for="${formId}-price">Цена сейчас</label>
      <div class="input-group">
        <input class="input" id="${formId}-price" name="current_price" type="number" min="0" step="any" value="${asset?.current_price ?? ''}" inputmode="decimal" placeholder="0,00">
        <span class="suffix" data-suffix>₽</span>
      </div>
      <div class="field-hint">По ней считается рыночная стоимость и нереализованный результат.</div>
    </div>
    <div class="field">
      <label for="${formId}-pdate">Дата цены</label>
      <input class="input" id="${formId}-pdate" name="price_date" type="date" value="${escapeAttr(asset?.price_date?.slice(0, 10) || isoDay(new Date()))}">
    </div>
    <div class="errors hidden" id="${formId}-errors"></div>
  </form>`;

  const modal = openModal({
    title: isEdit ? `Актив · ${asset.symbol}` : 'Новый актив',
    sub: 'Акции, облигации и фонды MOEX. Цена вводится вручную.',
    body,
    footer: `${isEdit ? `<button type="button" class="btn btn-sm btn-danger" data-del>${icon('trash')} Удалить</button>` : '<span class="small muted">Ctrl + Enter — сохранить</span>'}
      <div class="right">
        <button type="button" class="btn" data-cancel>Отмена</button>
        <button type="submit" class="btn btn-primary" form="${formId}">${isEdit ? 'Сохранить' : 'Добавить актив'}</button>
      </div>`,
  });

  const form = modal.overlay.querySelector(`#${formId}`);
  const errorsEl = form.querySelector(`#${formId}-errors`);
  const typeEl = form.querySelector('[name=type]');
  const currencyEl = form.querySelector('[name=currency]');

  function layout() {
    const isBond = typeEl.value === 'bond';
    form.querySelector('[data-section=bond]').classList.toggle('hidden', !isBond);
    for (const name of ['face', 'coupon', 'maturity']) form.querySelector(`[data-field=${name}]`).classList.toggle('hidden', !isBond);
    form.querySelector('[data-suffix]').textContent = currencyEl.value === 'RUB' ? '₽' : currencyEl.value;
  }

  function setError(list) {
    if (!list.length) { errorsEl.classList.add('hidden'); errorsEl.innerHTML = ''; return; }
    errorsEl.innerHTML = `<ul>${list.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>`;
    errorsEl.classList.remove('hidden');
    errorsEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const val = (name) => {
      const el = form.querySelector(`[name=${name}]`);
      if (!el || el.value === '') return null;
      const n = Number(el.value);
      return Number.isFinite(n) ? n : null;
    };
    const symbol = form.querySelector('[name=symbol]').value.trim().toUpperCase();
    const errors = [];
    if (!symbol) errors.push('Укажите тикер');
    else if (!/^[A-Z0-9._-]{1,24}$/.test(symbol)) errors.push('Некорректный тикер');
    setError(errors);
    if (errors.length) return;

    const submitBtn = modal.overlay.querySelector(`[form="${formId}"]`);
    submitBtn.disabled = true;
    try {
      const payload = {
        symbol,
        name: form.querySelector('[name=name]').value.trim(),
        type: typeEl.value,
        currency: currencyEl.value,
        sector: form.querySelector('[name=sector]').value.trim(),
        issuer: form.querySelector('[name=issuer]').value.trim(),
        face_value: typeEl.value === 'bond' ? val('face_value') : null,
        coupon_rate: typeEl.value === 'bond' ? val('coupon_rate') : null,
        maturity_date: typeEl.value === 'bond' ? (form.querySelector('[name=maturity_date]').value || null) : null,
        current_price: val('current_price'),
        price_date: val('current_price') !== null ? (form.querySelector('[name=price_date]').value || isoDay(new Date())) : null,
      };
      if (isEdit) await api.update('assets', asset.id, payload);
      else await api.create('assets', payload);
      modal.close();
      toast(isEdit ? 'Актив обновлён' : 'Актив добавлен', 'success');
      window.dispatchEvent(new Event('data:changed'));
    } catch (err) {
      setError([err.message]);
      toast(err.message, 'error');
    } finally {
      submitBtn.disabled = false;
    }
  });

  typeEl.addEventListener('change', layout);
  currencyEl.addEventListener('change', layout);
  form.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); form.requestSubmit(); }
  });
  modal.overlay.querySelector('[data-cancel]').addEventListener('click', () => modal.close());

  const delBtn = modal.overlay.querySelector('[data-del]');
  if (delBtn) {
    delBtn.addEventListener('click', async () => {
      const used = store.operations.filter((o) => Number(o.asset_id) === Number(asset.id)).length;
      const ok = await confirmDialog({
        title: 'Удалить актив?',
        text: used
          ? `По активу есть ${used} ${used === 1 ? 'операция' : 'операций'}. Сначала удалите их — иначе удаление не пройдёт.`
          : `${asset.symbol} будет удалён из справочника.`,
        confirmText: 'Удалить',
      });
      if (!ok) return;
      try {
        await api.remove('assets', asset.id);
        modal.close();
        toast('Актив удалён', 'success');
        window.dispatchEvent(new Event('data:changed'));
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  layout();
}
