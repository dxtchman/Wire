{
'use strict';

/* ---------- state ---------- */
const KEY = 'wire.v1';
const defaults = { follow: [], mute: [], hidden: [], read: {}, saved: {}, hideRead: false, images: true, ai: true, size: 1, tab: 'foryou' };
let S = { ...defaults };
try { S = { ...defaults, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch (e) {}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} };

let DATA = null;
let shown = 40;
let current = null;

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : '';
const httpsImg = u => /^https:\/\//i.test(u || '') ? u : '';
const lc = s => String(s || '').toLowerCase();

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2200);
}

/* ---------- time ---------- */
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
const startOfDay = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };
function dayLabel(d) {
  const diff = Math.round((startOfDay(Date.now()) - startOfDay(d)) / 864e5);
  return diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : dayFmt.format(d);
}
function timeCell(d) {
  const parts = clock.formatToParts(d);
  const main = parts.filter(p => p.type !== 'dayPeriod').map(p => p.value).join('').trim();
  const per = (parts.find(p => p.type === 'dayPeriod') || {}).value || '';
  return `${esc(main)}<small>${esc(per)}</small>`;
}
function ago(d) {
  const m = Math.round((Date.now() - d) / 6e4);
  if (m < 60) return `${Math.max(m, 1)} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} hr ago`;
  return `${Math.round(m / 1440)} d ago`;
}

/* ---------- filtering ---------- */
const textOf = it => lc(`${it.title} ${it.summary || ''} ${it.excerpt || ''}`);
const isMuted = it => S.mute.some(w => textOf(it).includes(lc(w)));
const isHidden = it => S.hidden.includes(it.feed) || S.hidden.includes(it.source);
const followHit = it => S.follow.find(w => textOf(it).includes(lc(w)));

function visible(tab) {
  if (!DATA) return [];
  const q = lc($('q').value.trim());
  let items = tab === 'saved'
    ? Object.values(S.saved).sort((a, b) => b.published.localeCompare(a.published))
    : DATA.items.filter(it => !isMuted(it) && !isHidden(it));
  if (tab !== 'saved' && tab !== 'foryou') items = items.filter(it => it.topic === tab);
  if (q) items = items.filter(it => textOf(it).includes(q) || lc(it.source).includes(q));
  if (S.hideRead && tab !== 'saved') items = items.filter(it => !S.read[it.id]);
  if (tab === 'foryou') items = forYou(items);
  return items;
}

// Followed stories first, then topics taken in turns so no single topic floods the feed.
function forYou(items) {
  const fresh = items.filter(it => Date.now() - new Date(it.published) < 36 * 36e5);
  const pool = fresh.length >= 30 ? fresh : items;
  const hits = pool.filter(followHit);
  const rest = pool.filter(it => !followHit(it));
  const byTopic = {};
  for (const it of rest) (byTopic[it.topic] ||= []).push(it);
  const queues = Object.values(byTopic);
  const mixed = [];
  while (queues.some(q => q.length)) for (const q of queues) if (q.length) mixed.push(q.shift());
  return [...hits, ...mixed];
}

/* ---------- render ---------- */
function renderTabs() {
  const tabs = [{ id: 'foryou', name: 'For you' }, ...(DATA ? DATA.topics : []), { id: 'saved', name: 'Saved' }];
  const savedN = Object.keys(S.saved).length;
  $('tabs').innerHTML = tabs.map(t =>
    `<button class="tab" role="tab" data-tab="${esc(t.id)}" aria-selected="${S.tab === t.id}">${esc(t.name)}${t.id === 'saved' && savedN ? `<span class="n">${savedN}</span>` : ''}</button>`
  ).join('');
}

function renderWeather() {
  const w = DATA && DATA.weather;
  const el = $('weather');
  if (!w || !w.periods || !w.periods.length || !['foryou', 'local'].includes(S.tab)) { el.hidden = true; return; }
  const [now, ...next] = w.periods;
  el.innerHTML = `
    <div class="wx-now">${esc(now.temp)}°</div>
    <div class="wx-txt"><b>${esc(w.place)} · ${esc(now.name)}</b>${esc(now.short)}${now.wind ? ` · wind ${esc(now.wind)}` : ''}
      ${(w.alerts || []).map(a => `<span class="alert">${esc(a.event)}</span>`).join('')}</div>
    <div class="wx-next">${next.slice(0, 3).map(p => `<div><b>${esc(p.temp)}°</b>${esc(p.name.replace('This Afternoon', 'Today').replace(/ Night$/, ' night'))}</div>`).join('')}</div>`;
  el.hidden = false;
}

function renderBrief() {
  const el = $('brief');
  const b = (DATA && DATA.briefs) || {};
  if (!DATA || !S.ai || S.tab === 'saved' || $('q').value.trim()) { el.hidden = true; return; }
  let inner = '';
  if (S.tab === 'foryou') {
    // compact: the top line from each topic; the full brief lives on each topic tab
    const rows = DATA.topics.map(t => {
      const bl = (b[t.id] && b[t.id].bullets) || [];
      return bl.length ? `<li><button class="tg" data-tab="${esc(t.id)}">${esc(t.name)}</button>${esc(bl[0])}</li>` : '';
    }).join('');
    if (rows) inner = `<ul class="compact">${rows}</ul>`;
  } else {
    const bl = (b[S.tab] && b[S.tab].bullets) || [];
    if (bl.length) inner = `<ul>${bl.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`;
  }
  if (!inner) { el.hidden = true; return; }
  el.innerHTML = `<h2><span>The brief</span><span>AI summary</span></h2>${inner}`;
  el.hidden = false;
}

function storyHTML(it) {
  const d = new Date(it.published);
  const hit = followHit(it);
  const sum = (S.ai && it.summary) || it.excerpt || '';
  const img = S.images && httpsImg(it.image);
  const topicName = S.tab === 'foryou' || S.tab === 'saved' ? (DATA.topics.find(t => t.id === it.topic) || {}).name : '';
  return `<li class="story${S.read[it.id] ? ' read' : ''}" data-id="${esc(it.id)}" tabindex="0">
    <div class="t">${timeCell(d)}</div>
    <div>
      <div class="s-meta"><span class="src">${esc(it.source)}</span>${topicName ? `<span>${esc(topicName)}</span>` : ''}${it.also && it.also.length ? `<span>+${it.also.length} more</span>` : ''}${hit ? `<span class="follow">${esc(hit)}</span>` : ''}</div>
      <h3 class="s-title">${esc(it.title)}</h3>
      ${sum ? `<p class="s-sum">${esc(sum)}</p>` : ''}
    </div>
    ${img ? `<img class="thumb" src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span></span>'}
  </li>`;
}

function renderList() {
  const items = visible(S.tab);
  const chrono = S.tab !== 'foryou';
  let html = '', lastDay = '';
  for (const it of items.slice(0, shown)) {
    if (chrono) {
      const dl = dayLabel(new Date(it.published));
      if (dl !== lastDay) { html += `<li class="day">${esc(dl)}</li>`; lastDay = dl; }
    }
    html += storyHTML(it);
  }
  if (items.length > shown) html += `<li><button class="more" id="more">Show more (${items.length - shown})</button></li>`;
  $('list').innerHTML = html;
  const empty = $('empty');
  empty.hidden = items.length > 0 || !DATA;
  empty.textContent = S.tab === 'saved' ? 'Nothing saved yet. Open a story and tap Save.'
    : $('q').value.trim() ? 'No stories match that search.'
    : S.hideRead ? "You're all caught up." : 'No stories here right now.';
}

function renderStamp() {
  if (!DATA) return;
  const g = new Date(DATA.generated);
  const bad = DATA.feeds.filter(f => !f.ok).length;
  $('stamp').textContent = `Updated ${ago(g)} · ${DATA.items.length} stories${bad ? ` · ${bad} feed${bad > 1 ? 's' : ''} down` : ''}`;
}

function render() {
  document.documentElement.dataset.size = S.size;
  renderTabs(); renderStamp(); renderWeather(); renderBrief(); renderList();
}

/* ---------- reader ---------- */
function findItem(id) {
  return (DATA && DATA.items.find(i => i.id === id)) || S.saved[id];
}

function openReader(id) {
  const it = findItem(id);
  if (!it) return;
  current = it;
  S.read[it.id] = Date.now(); save();
  const d = new Date(it.published);
  $('rMeta').innerHTML = `<b>${esc(it.source)}</b> · ${esc(dayLabel(d))} ${esc(clock.format(d))}`;
  $('rTitle').textContent = it.title;
  const img = $('rImg'), src = httpsImg(it.image);
  img.hidden = !src || !S.images; if (src) img.src = src;
  const ai = $('rAi');
  ai.hidden = !(S.ai && it.summary);
  ai.querySelector('p').textContent = it.summary || '';
  const body = $('rBody');
  if (it.body && it.body.length) {
    body.innerHTML = it.body.map(p => `<p>${esc(p)}</p>`).join('');
  } else {
    body.innerHTML = (it.excerpt ? `<p>${esc(it.excerpt)}</p>` : '') +
      `<p class="thin">This source only shares the headline${it.excerpt ? ' and a teaser' : ''} in its feed. Open it to read the full story.</p>`;
  }
  const link = $('rLink');
  link.href = safeUrl(it.link) || '#';
  link.textContent = `Read at ${it.source}`;
  const also = (it.also || []).filter(a => safeUrl(a.link));
  $('rAlso').hidden = !also.length;
  $('rAlso').innerHTML = also.length ? 'Also covered by: ' + also.map(a => `<a href="${esc(a.link)}" target="_blank" rel="noopener noreferrer">${esc(a.source)}</a>`).join('') : '';
  $('rMuteSrc').textContent = `Hide ${it.source}`;
  $('rMuteForm').hidden = true;
  syncSave();
  openSheet('reader');
  renderList();
}

function syncSave() {
  const on = current && S.saved[current.id];
  $('rSave').textContent = on ? 'Saved' : 'Save';
  $('rSave').classList.toggle('on', !!on);
}

/* ---------- sheets with back-button support ---------- */
function openSheet(id) {
  const el = $(id);
  if (el.hidden) history.pushState({ sheet: id }, '');
  el.hidden = false; el.scrollTop = 0;
  document.body.style.overflow = 'hidden';
  el.querySelector('[data-close]').focus({ preventScroll: true });
}
function closeSheets() {
  for (const id of ['reader', 'settings']) $(id).hidden = true;
  document.body.style.overflow = '';
}
window.addEventListener('popstate', closeSheets);
document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => history.back()));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && (!$('reader').hidden || !$('settings').hidden)) history.back();
});

/* ---------- settings ---------- */
function chips(el, list, key) {
  el.innerHTML = list.map((w, i) => `<button class="chip" data-key="${key}" data-i="${i}" aria-label="Remove ${esc(w)}">${esc(w)}<span>✕</span></button>`).join('');
}
function renderSettings() {
  chips($('followChips'), S.follow, 'follow');
  chips($('muteChips'), S.mute, 'mute');
  $('optHideRead').checked = S.hideRead;
  $('optImages').checked = S.images;
  $('optAi').checked = S.ai;
  document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.size === +S.size)));
  if (!DATA) return;
  let html = '';
  for (const t of DATA.topics) {
    html += `<li class="grp">${esc(t.name)}</li>`;
    for (const f of DATA.feeds.filter(f => f.topic === t.id)) {
      html += `<li><label><input type="checkbox" data-src="${esc(f.name)}" ${S.hidden.includes(f.name) ? '' : 'checked'}>${esc(f.name)}</label>
        <span class="ct${f.ok ? '' : ' bad'}">${f.ok ? `${f.count} stories` : 'failed'}</span></li>`;
    }
  }
  const feedNames = new Set(DATA.feeds.map(f => f.name));
  const extra = S.hidden.filter(h => !feedNames.has(h));
  if (extra.length) {
    html += `<li class="grp">Hidden publishers</li>`;
    html += extra.map(h => `<li><label><input type="checkbox" data-src="${esc(h)}">${esc(h)}</label></li>`).join('');
  }
  $('sourceList').innerHTML = html;
}

function addWord(key, input) {
  const v = input.value.trim();
  if (!v) return;
  if (!S[key].some(w => lc(w) === lc(v))) S[key].push(v);
  input.value = ''; save(); renderSettings(); render();
}

$('followForm').addEventListener('submit', e => { e.preventDefault(); addWord('follow', $('followInput')); });
$('muteForm').addEventListener('submit', e => { e.preventDefault(); addWord('mute', $('muteInput')); });
$('settings').addEventListener('click', e => {
  const c = e.target.closest('.chip');
  if (c) { S[c.dataset.key].splice(+c.dataset.i, 1); save(); renderSettings(); render(); }
  const sz = e.target.closest('.seg button');
  if (sz) { S.size = +sz.dataset.size; save(); renderSettings(); render(); }
  if (e.target.id === 'clearRead') { S.read = {}; save(); render(); toast('Everything marked unread'); }
});
$('settings').addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.src) {
    const n = t.dataset.src;
    S.hidden = t.checked ? S.hidden.filter(h => h !== n) : [...new Set([...S.hidden, n])];
  }
  if (t.id === 'optHideRead') S.hideRead = t.checked;
  if (t.id === 'optImages') S.images = t.checked;
  if (t.id === 'optAi') S.ai = t.checked;
  save(); render();
});

/* ---------- events ---------- */
$('tabs').addEventListener('click', e => {
  const b = e.target.closest('.tab');
  if (!b) return;
  S.tab = b.dataset.tab; shown = 40; save(); render();
  window.scrollTo({ top: 0 });
  b.scrollIntoView({ inline: 'nearest', block: 'nearest' });
});
$('brief').addEventListener('click', e => {
  const b = e.target.closest('.tg');
  if (!b) return;
  S.tab = b.dataset.tab; shown = 40; save(); render(); window.scrollTo({ top: 0 });
});
$('list').addEventListener('click', e => {
  if (e.target.id === 'more') { shown += 40; renderList(); return; }
  const li = e.target.closest('.story');
  if (li) openReader(li.dataset.id);
});
$('list').addEventListener('keydown', e => {
  const li = e.target.closest('.story');
  if (li && e.key === 'Enter') openReader(li.dataset.id);
});
$('list').addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.replaceWith(document.createElement('span')); }, true);
$('rImg').addEventListener('error', () => { $('rImg').hidden = true; });

$('btnSearch').addEventListener('click', () => {
  const row = $('searchRow');
  row.hidden = !row.hidden;
  if (!row.hidden) $('q').focus(); else { $('q').value = ''; render(); }
});
let qTimer;
$('q').addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(() => { shown = 40; render(); }, 150); });
$('btnSettings').addEventListener('click', () => { renderSettings(); openSheet('settings'); });
$('btnRefresh').addEventListener('click', () => load(true));

$('rSave').addEventListener('click', () => {
  if (!current) return;
  if (S.saved[current.id]) delete S.saved[current.id]; else S.saved[current.id] = current;
  save(); syncSave(); renderTabs();
});
$('rCopy').addEventListener('click', async () => {
  if (!current) return;
  const url = safeUrl(current.link);
  try {
    if (navigator.share) await navigator.share({ title: current.title, url });
    else { await navigator.clipboard.writeText(url); toast('Link copied'); }
  } catch (e) { /* share cancelled */ }
});
$('rMuteSrc').addEventListener('click', () => {
  if (!current) return;
  S.hidden = [...new Set([...S.hidden, current.source])]; save();
  toast(`${current.source} hidden`); history.back(); render();
});
$('rMuteWord').addEventListener('click', () => { $('rMuteForm').hidden = false; $('rMuteInput').focus(); });
$('rMuteForm').addEventListener('submit', e => {
  e.preventDefault();
  const v = $('rMuteInput').value.trim();
  if (!v) return;
  addWord('mute', $('rMuteInput'));
  toast(`Muted “${v}”`); history.back();
});
if (navigator.share) $('rCopy').textContent = 'Share';

/* ---------- data ---------- */
async function load(manual) {
  const btn = $('btnRefresh');
  btn.classList.add('spin');
  try {
    const r = await fetch(`data.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    const next = await r.json();
    const fresh = !DATA || next.generated !== DATA.generated;
    DATA = next;
    if (!DATA.topics.some(t => t.id === S.tab) && !['foryou', 'saved'].includes(S.tab)) S.tab = 'foryou';
    render();
    if (manual) toast(fresh ? 'Feed updated' : 'Already up to date');
  } catch (e) {
    if (!DATA) { $('stamp').textContent = "Couldn't load stories"; $('empty').hidden = false; $('empty').textContent = 'No connection, and nothing saved offline yet.'; }
    else if (manual) toast("Couldn't reach the server");
  } finally {
    btn.classList.remove('spin');
  }
}

// prune read marks older than 2 weeks
const cutoff = Date.now() - 14 * 864e5;
for (const [k, v] of Object.entries(S.read)) if (v < cutoff) delete S.read[k];
save();

render();
load(false);
setInterval(renderStamp, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(false); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
