// Спільна логіка розрахунку: її використовують і Mini App (index.html), і бот (add-on Home Assistant).
// Змінюйте формули тільки тут — тоді калькулятор і бот завжди рахують однаково.

export const US_STATES = 'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
const TWO_WORD_MAKES = ['harley davidson', 'royal enfield', 'moto guzzi', 'mv agusta', 'can am'];
// Harley-Davidson: кубічні дюйми → см³
export const CUBIC_INCH = { 96: 1584, 103: 1690, 107: 1746, 110: 1801, 114: 1868, 117: 1923, 120: 1977, 121: 1977 };
const titleCase = s => s.replace(/\b\w/g, c => c.toUpperCase());

// ---------- Посилання на лот ----------
export function parseLink(raw, cfg) {
  raw = (raw || '').trim();
  if (!raw) return {};
  const m = raw.match(/https?:\/\/\S+|(?:www\.)?(?:copart|iaai)\.com\/\S+/i);
  if (!m) return { error: 'Не схоже на посилання' };
  let url;
  try { url = new URL(/^https?:\/\//i.test(m[0]) ? m[0] : 'https://' + m[0]); } catch { return { error: 'Не схоже на посилання' }; }
  const host = url.hostname.replace(/^www\./, '');
  let auctionIdx = cfg.auctions.findIndex(a => (a.hosts || []).some(h => host.endsWith(h)));
  if (auctionIdx < 0) auctionIdx = cfg.auctions.length - 1;
  const r = { url: url.href, auctionIdx, auctionId: cfg.auctions[auctionIdx].id };

  const parts = url.pathname.split('/').filter(Boolean);
  const idPart = parts.find(p => /^\d{6,}/.test(p));
  if (idPart) r.lotId = idPart.match(/^\d+/)[0];

  // Copart: /lot/73262616/salvage-2025-harley-davidson-flhtp-nh-candia
  const slug = decodeURIComponent(parts.length ? parts[parts.length - 1] : '').toLowerCase();
  const t = slug.split('-').filter(Boolean);
  const yi = t.findIndex(x => /^(19[89]\d|20[0-3]\d)$/.test(x));
  if (yi < 0) return r;
  r.year = +t[yi];
  let mi = yi + 1;
  const makeLen = TWO_WORD_MAKES.includes(t.slice(mi, mi + 2).join(' ')) ? 2 : 1;
  r.make = titleCase(t.slice(mi, mi + makeLen).join(' '));
  mi += makeLen;
  // штат шукаємо справа наліво; після нього має йти хоча б одне слово міста
  let si = -1;
  for (let j = t.length - 2; j >= mi; j--) if (US_STATES.includes(t[j].toUpperCase())) { si = j; break; }
  r.modelTokens = t.slice(mi, si < 0 ? t.length : si);
  r.model = r.modelTokens.join(' ').toUpperCase();
  if (si >= 0) { r.state = t[si].toUpperCase(); r.city = titleCase(t.slice(si + 1).join(' ')); }
  r.cc = guessCc(r.modelTokens, r.year, cfg);
  return r;
}

// Лот із параметра запуску бота: copart_73262616_5000
export function parseStartParam(p, cfg) {
  const m = String(p || '').match(/^([a-z]+)_(\d+)(?:_(\d+))?/i);
  if (!m) return null;
  const auctionIdx = cfg.auctions.findIndex(a => a.id === m[1].toLowerCase());
  if (auctionIdx < 0) return null;
  return { auctionIdx, auctionId: m[1].toLowerCase(), lotId: m[2], bid: m[3] ? +m[3] : null };
}
export function startParam(lot, bid) {
  if (!lot.lotId || lot.auctionId === 'other') return null;
  return `${lot.auctionId}_${lot.lotId}_${Math.round(bid || 0)}`;
}
export function lotUrl(auctionId, lotId) {
  if (auctionId === 'copart') return `https://www.copart.com/lot/${lotId}`;
  if (auctionId === 'iaai') return `https://www.iaai.com/VehicleDetail/${lotId}~US`;
  return null;
}

// ---------- Об'єм двигуна ----------
export function guessCc(tokens, year, cfg) {
  tokens = tokens || [];
  for (const x of tokens) { const m = x.match(/^(\d{3,4})cc$/); if (m) return { cc: +m[1], why: 'з посилання' }; }
  for (const x of tokens) if (CUBIC_INCH[x]) return { cc: CUBIC_INCH[x], why: `${x} куб. дюймів` };
  const candidates = [...tokens, tokens.join(' '), tokens.join('')];
  for (const rule of cfg.ccRules || []) {
    if (rule.from && year < rule.from) continue;
    if (rule.to && year > rule.to) continue;
    let re; try { re = new RegExp(rule.pattern, 'i'); } catch { continue; }
    if (candidates.some(c => re.test(c))) return { cc: rule.cc, why: 'за моделлю й роком' };
  }
  return null;
}

// Поле "Engine" зі сторінки аукціону, напр. "1.87L (114)" або "1.9L 2"
export function ccFromEngine(engine, tokens, year, cfg) {
  const s = String(engine || '');
  const ci = s.match(/\((\d{2,3})\)|(\d{2,3})\s*(?:ci|cu)/i);
  if (ci && CUBIC_INCH[ci[1] || ci[2]]) return { cc: CUBIC_INCH[ci[1] || ci[2]], why: `з лота: ${s.trim()}` };
  const ccm = s.match(/(\d{3,4})\s*cc/i);
  if (ccm) return { cc: +ccm[1], why: `з лота: ${s.trim()}` };
  const rule = guessCc(tokens, year, cfg);
  const l = s.match(/(\d\.\d{1,2})\s*L/i);
  if (l) {
    const approx = Math.round(parseFloat(l[1]) * 1000);
    if (rule && Math.abs(rule.cc - approx) <= 60) return { cc: rule.cc, why: `з лота: ${s.trim()}` };
    return { cc: approx, why: `з лота: ${s.trim()} (приблизно)` };
  }
  return rule;
}

// ---------- Розрахунок ----------
export const statesOf = zone => String(zone.states || '').toUpperCase().split(/[\s,]+/).filter(Boolean);
export const zoneOf = (cfg, state) => cfg.usDelivery.find(z => statesOf(z).includes(String(state || '').toUpperCase()));

// Сума одного збору: фіксована (amount) або за таблицею діапазонів ціни (tiers: fee у $ або percent)
export function feeAmount(f, bid) {
  if (!f.tiers?.length) return +f.amount || 0;
  const t = f.tiers.find(t => t.upTo == null || bid <= t.upTo) || f.tiers[f.tiers.length - 1];
  return t.percent != null ? bid * t.percent / 100 : (+t.fee || 0);
}

// Усі збори аукціону для цієї ставки
export function auctionFees(auction, bid) {
  return (auction.fees || []).map(f => ({ name: f.name, amount: feeAmount(f, bid), inCustoms: !!f.inCustoms }));
}

// input: { bid, cc, auctionIdx, state, freightIdx? } — якщо фрахт не вказано, береться порт зони
export function calculate(cfg, input) {
  const c = cfg.customs;
  const bid = +input.bid || 0, cc = +input.cc || 0;
  const auction = cfg.auctions[input.auctionIdx] || cfg.auctions[0];
  const zone = zoneOf(cfg, input.state);
  const frIdx = input.freightIdx != null && input.freightIdx !== '' ? +input.freightIdx : zone?.freight;
  const fr = cfg.freight[frIdx];
  const fees = auctionFees(auction, bid);
  const feesTotal = fees.reduce((s, f) => s + f.amount, 0);
  const feesInCustoms = fees.filter(f => f.inCustoms).reduce((s, f) => s + f.amount, 0);
  const lotCost = bid + feesInCustoms;                       // ціна лота + комісія аукціону (як у таблиці)
  // «Вхід і покупка» (cfg.auctionEntry, однаковий для Copart і IAAI) — окрема оплата: не входить ні в комісію, ні в митну вартість, ні в % за переказ
  // Якщо ціна лота + комісія аукціону менше $4 000 — оплата лоту фіксовано $25
  const smallPayment = bid + feesTotal < 4000;
  const payment = smallPayment ? 25 : cfg.payment.fixed + (bid + feesTotal) * cfg.payment.percent / 100;
  const customsValue = lotCost + c.deliveryForCustomsValue;
  const duty = customsValue * c.dutyPercent / 100;
  const excise = cc * c.exciseEurPerCc * cfg.eurUsd;
  const vat = (customsValue + duty + excise) * c.vatPercent / 100;
  const lines = [
    ['Ціна лота', bid],
    ['Комісія аукціону', feesTotal, auction.name],
    ['Вхід і покупка на аукціоні', auction.hosts?.length ? +cfg.auctionEntry || 0 : 0],
    [cfg.payment.label, payment, smallPayment ? 'лот + комісія до $4 000' : `${cfg.payment.fixed}$ + ${cfg.payment.percent}%`],
    ['Доставка по США', zone ? zone.price : 0, zone ? `${input.state} · ${zone.name}` : 'оберіть штат'],
    ['Фрахт', fr ? fr.price : 0, fr?.name],
    ['Комплекс послуг Литва', cfg.lithuania],
    ['Мито', duty, `${c.dutyPercent}% від (лот + ${c.deliveryForCustomsValue}$)`],
    ['Акциз', excise, cc ? `${cc} см³ × ${c.exciseEurPerCc}€` : 'вкажіть об\'єм'],
    ['ПДВ', vat, `${c.vatPercent}% від (митна вартість + мито + акциз)`],
    ['Доставка Львів – Київ', cfg.lvivKyiv],
    ['Брокер', cfg.broker],
    ['Послуги підбору, купівлі, супроводу', cfg.services],
    ['Сертифікація', cfg.certification],
    ['Постановка на облік', cfg.registration],
  ].filter(l => l[1] > 0 || ['Ціна лота', 'Доставка по США', 'Акциз'].includes(l[0]));
  return { lines, total: lines.reduce((s, l) => s + l[1], 0), zone, freightIdx: frIdx, auction, fees, feesTotal };
}

export const usd = n => '$' + Math.round(n).toLocaleString('uk-UA');
export const uah = n => Math.round(n).toLocaleString('uk-UA') + ' ₴';

// Текст розрахунку для Telegram (менеджеру, «Поділитися», відповідь бота)
export function summaryText(cfg, { title, link, state, cc, extra = [] }, result) {
  return [
    `Розрахунок пригону${title ? ': ' + title : ''}`,
    link,
    `Штат: ${state || '—'} · Об'єм: ${cc || '—'} см³`,
    ...extra,
    '',
    ...result.lines.map(([n, v]) => `${n}: ${usd(v)}`),
    '',
    `Разом: ${usd(result.total)} (≈ ${uah(result.total * cfg.usdUah)})`,
  ].filter(x => x != null && x !== false).join('\n');
}
