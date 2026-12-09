import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MAX = 25 * 1024 * 1024;
const STICKERS = ['👏', '🔥', '💯', '⭐', '❤️', '🙌', '😂', '💡'];
const store = { get(k) { try { return localStorage.getItem(k) } catch { return null } }, set(k, v) { try { localStorage.setItem(k, v) } catch { } } };

let sb = null, session = null, uid = null, role = null, isTeacher = false;
let classes = [], classId = null, myNames = {}, topics = [], subs = [], reactions = [], reviews = {}, roster = [], views = [], comments = [], holds = [];
let mode = 'link', file = null, busy = false, joining = false;
const urlCache = new Map(); // storage path -> {url, exp}

// ---------- helpers ----------
const fmtTime = t => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) };
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return '' } };
const isCanva = u => { try { return /(^|\.)canva\.(com|link|site)$/.test(new URL(u).hostname) } catch { return false } };
const topicName = id => topics.find(t => t.id === id)?.title || 'Untitled topic';
const curClass = () => classes.find(c => c.id === classId);
function tilt(id) { let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) | 0; return ((Math.abs(h) % 7) - 3) * 0.6 }
function setHtml(el, h) { if (el._h !== h) { el.innerHTML = h; el._h = h } }
function setStatus(t) { $('#status').textContent = t }
function msg(el, text, kind) { const m = $(el); m.textContent = text; m.className = 'msg show ' + kind }
function clearMsg(el) { $(el).className = 'msg' }
const isMobile = () => matchMedia('(max-width:700px)').matches;
let feedPref = null; // null = automatic (feed on phones, grid on computers)
const feedOn = () => feedPref ?? isMobile();

// Canva short links (canva.link/abc…, canva.com/d/abc…) can't be shown in a frame, and the browser
// can't follow them itself, so a small Supabase function expands them to the full design link.
const isCanvaShort = u => /^https:\/\/(canva\.link\/[A-Za-z0-9_-]+|(www\.)?canva\.com\/d\/[A-Za-z0-9_-]+)\/?$/.test((u || '').trim());
const expanded = new Map(Object.entries(JSON.parse(localStorage.getItem('vf-canva') || '{}')));
async function expandCanva(u) {
  if (!isCanvaShort(u)) return u;
  if (expanded.has(u)) return expanded.get(u);
  try {
    const r = await fetch(`${SUPABASE_URL}/functions/v1/resolve-canva`, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY }, body: JSON.stringify({ url: u }) });
    const j = await r.json();
    if (j.url && /^https:\/\/www\.canva\.com\/design\//.test(j.url)) {
      expanded.set(u, j.url);
      try { localStorage.setItem('vf-canva', JSON.stringify(Object.fromEntries([...expanded].slice(-300)))) } catch { }
      return j.url;
    }
  } catch { }
  return u;
}
const expanding = new Set();
const canvaLink = u => expanded.get(u) || u;
// Turn a Canva share link into its embeddable player, so it plays inside VidFlip.
function canvaEmbed(u) {
  try {
    const url = new URL(canvaLink(u));
    if (!/(^|\.)canva\.com$/.test(url.hostname)) return null;
    let m = url.pathname.match(/^\/design\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/(view|watch|edit)\/?$/);
    if (m) return `https://www.canva.com/design/${m[1]}/${m[2]}/view?embed`;
    m = url.pathname.match(/^\/design\/([A-Za-z0-9_-]+)\/(view|watch)\/?$/);
    if (m) return `https://www.canva.com/design/${m[1]}/view?embed`;
  } catch { }
  return null;
}
// Students sometimes paste Canva's whole embed code; pull the link out of it.
function cleanLink(v) {
  v = v.trim();
  const m = v.match(/src=["']([^"']+)["']/i) || v.match(/https:\/\/\S+/);
  return m ? m[1] || m[0] : v;
}

// ---------- views ----------
const VIEWS = ['setup', 'home', 'submit', 'board', 'teacher', 'guide'];
function tabsFor() {
  if (role === 'student') return [['submit', 'Post a video'], ['board', 'Class wall'], ['guide', 'How to post']];
  if (role === 'teacher') return [['teacher', 'Teacher'], ['board', 'Class wall']];
  return [];
}
function show(v) {
  let allowed = role ? tabsFor().map(t => t[0]) : ['home'];
  if (role === 'student') allowed = classes.length ? [...allowed, 'join'] : ['join'];
  if (!sb) allowed = ['setup'];
  else allowed.push('guide');
  if (!allowed.includes(v)) v = allowed[0];
  if (v !== 'guide') $$('.howto').forEach(x => x.pause());
  $('#guideback').href = role === 'student' && classes.length ? '#submit' : role === 'teacher' ? '#teacher' : '#';
  const sec = v === 'join' ? 'home' : v;
  for (const s of VIEWS) $('#v-' + s).hidden = s !== sec;
  $('#teacherbox').hidden = role === 'student';
  for (const a of $$('nav a')) a.dataset.v === v ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  setFeed(v === 'board' && feedOn() && boardItems().items.length > 0);
  if (v === 'board') observeFeed();
}
function route() { show((location.hash || '#').slice(1)) }
addEventListener('hashchange', route);
addEventListener('resize', () => { if (!$('#v-board').hidden) route() });

function renderChrome() {
  const tabs = tabsFor();
  $('#nav').hidden = !tabs.length || (role === 'student' && !classes.length);
  setHtml($('#nav'), tabs.map(([v, l]) => `<a href="#${v}" data-v="${v}">${l}</a>`).join(''));
  $('#fexit').textContent = role === 'teacher' ? 'Teacher' : 'Post';
  $('#fexit').href = role === 'teacher' ? '#teacher' : '#submit';
  $('#signout').hidden = !session;
  $('#joinmore').hidden = role !== 'student';
  const pick = $('#classpick');
  pick.hidden = !classes.length;
  setHtml(pick, classes.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join(''));
  if (classId) pick.value = classId;
}

// ---------- data ----------
async function loadClasses() {
  const { data, error } = await sb.from('classes').select('id,name,code,teacher_id,created_at').order('created_at');
  if (error) throw error;
  classes = data || [];
  if (role === 'student') {
    const { data: m } = await sb.from('members').select('class_id,name').eq('user_id', uid);
    myNames = Object.fromEntries((m || []).map(r => [r.class_id, r.name]));
  }
  const saved = store.get('vf-class');
  if (!classes.some(c => c.id === classId)) classId = classes.some(c => c.id === saved) ? saved : classes[classes.length - 1]?.id || null;
}

async function signedUrls(paths) {
  const now = Date.now(), need = paths.filter(p => !(urlCache.get(p)?.exp > now + 60000));
  if (need.length) {
    const { data } = await sb.storage.from('videos').createSignedUrls(need, 3600);
    for (const r of data || []) if (r.signedUrl) urlCache.set(r.path, { url: r.signedUrl, exp: now + 3600 * 1000 });
  }
}

let loading = false;
async function loadClass() {
  if (!classId || loading) return;
  loading = true;
  try {
    const [t, s] = await Promise.all([
      sb.from('topics').select('*').eq('class_id', classId).order('created_at', { ascending: false }),
      sb.from('submissions').select('*').eq('class_id', classId).order('created_at', { ascending: false }),
    ]);
    if (t.error) throw t.error; if (s.error) throw s.error;
    topics = t.data || []; subs = s.data || [];
    const ids = subs.map(x => x.id);
    reactions = [];
    if (ids.length) {
      const r = await sb.from('reactions').select('submission_id,user_id,emoji,created_at').in('submission_id', ids);
      reactions = r.data || [];
      const cm = await sb.from('comments').select('*').in('submission_id', ids).order('created_at', { ascending: true }).limit(5000);
      comments = (cm.data || []).sort((a, b) => a.created_at.localeCompare(b.created_at));
    } else comments = [];
    if (role === 'teacher') {
      reviews = {};
      if (ids.length) {
        const r = await sb.from('reviews').select('*').in('submission_id', ids);
        for (const x of r.data || []) reviews[x.submission_id] = x;
      }
      const m = await sb.from('members').select('user_id,name,joined_at').eq('class_id', classId).order('name');
      roster = m.data || [];
      const w = await sb.from('views').select('*').eq('class_id', classId).order('started_at', { ascending: false }).limit(5000);
      views = w.data || [];
      const h = await sb.from('comment_holds').select('*').eq('class_id', classId);
      holds = h.data || [];
      const ps = await sb.rpc('pin_status', { cid: classId });
      pinStatus = Object.fromEntries((ps.data || []).map(x => [x.user_id, x.has_pin]));
    }
    await signedUrls(subs.filter(x => x.kind === 'file').map(x => x.storage_path));
    setStatus(role === 'teacher' ? 'Signed in as the teacher' : `Signed in as ${myNames[classId] || 'a student'}`);
  } catch (e) {
    setStatus('Could not reach the class. Check your connection.');
    console.error(e);
  } finally { loading = false }
  render();
}

// ---------- rendering ----------
function screen(it, big) {
  if (it.kind === 'file') {
    const u = urlCache.get(it.storage_path)?.url;
    return `<div class="screen">${u ? `<video controls preload="none" data-lazy playsinline src="${esc(u)}"></video>` : '<small style="color:#bbb">Video unavailable</small>'}</div>`;
  }
  const ok = /^https:\/\//.test(it.url || '');
  if (!ok) return '<div class="screen"><small style="color:#bbb">Link unavailable</small></div>';
  const emb = it.kind === 'canva' ? canvaEmbed(it.url) : null;
  const open = `<a class="open" href="${esc(emb ? emb.replace('?embed', '') : it.url)}" target="_blank" rel="noopener noreferrer">Open ↗</a>`;
  if (emb) return `<div class="screen" data-embed="${esc(emb)}">${open}<button type="button" class="play" data-play aria-label="Play ${esc(it.title)}"><span class="tri"></span><small>Play video</small></button></div>`;
  return `<div class="screen"><a class="play" href="${esc(it.url)}" target="_blank" rel="noopener noreferrer"><span class="tri"></span><small>${it.kind === 'canva' ? 'Watch on Canva' : 'Open video'} · ${esc(hostOf(it.url))}</small></a></div>`;
}

function fillSelect(sel, list, empty, keep) {
  const cur = keep ?? sel.value;
  setHtml(sel, list.length ? list.map(t => `<option value="${esc(t.id)}">${esc(t.title)}</option>`).join('') : `<option value="">${empty}</option>`);
  if (list.some(t => t.id === cur)) sel.value = cur;
}

function fillTopicSelects() {
  const open = topics.filter(t => t.open);
  fillSelect($('#topic'), open, 'No open topics yet', $('#topic').value || store.get('vf-topic'));
  const b = $('#btopic').value || $('#topic').value;
  fillSelect($('#btopic'), topics, 'No topics yet', b);
  fillSelect($('#ftopic'), topics, 'No topics yet', $('#btopic').value);
  const tcur = $('#ttopic').value;
  setHtml($('#ttopic'), '<option value="">All topics</option>' + topics.map(t => `<option value="${esc(t.id)}">${esc(t.title)}</option>`).join(''));
  if (topics.some(t => t.id === tcur)) $('#ttopic').value = tcur;
}

function renderTopicCard() {
  const t = topics.find(x => x.id === $('#topic').value);
  $('#tcard').innerHTML = t ? `<div class="lab">Your teacher asks</div><h2>${esc(t.title)}</h2><p style="margin:0;white-space:pre-wrap">${esc(t.prompt || '')}</p>
  <ol class="steps"><li>Make your video in Canva.</li><li>Share it as "Anyone with the link can view" and paste the link here.</li><li>Add a title and submit. Then check the class wall.</li></ol>`
    : `<div class="lab">No topic yet</div><h2>Waiting for your teacher</h2><p style="margin:0">When your teacher posts a topic, it will appear here.</p>`;
  $('#postingas').textContent = myNames[classId] ? `Posting as ${myNames[classId]} in ${curClass()?.name || 'your class'}` : '';
}

function renderMine() {
  const mine = subs.filter(s => s.user_id === uid);
  $('#mine').innerHTML = mine.length ? mine.map(it => `<div><span><b>${esc(it.title)}</b><br><span class="hint">${esc(topicName(it.topic_id))} · ${esc(fmtTime(it.created_at))}</span>${it.on_wall ? '' : '<br><span class="flag soft">Your teacher kept this one off the class wall</span>'}</span><button class="ghost small" data-del="${esc(it.id)}">Delete</button></div>`).join('')
    : '<p class="hint">Nothing posted yet.</p>';
}

// Keyed DOM patch so playing videos aren't reloaded on refresh.
function patch(box, rows, emptyHtml) {
  if (!rows.length) { box.innerHTML = emptyHtml; return }
  const old = new Map(); for (const c of [...box.children]) if (c.dataset.k) old.set(c.dataset.k, c); else c.remove();
  let prev = null;
  for (const r of rows) {
    let el = old.get(r.key);
    if (el && el._h !== r.html) { el.remove(); el = null }
    if (!el) { const t = document.createElement('template'); t.innerHTML = r.html.trim(); el = t.content.firstElementChild; el.dataset.k = r.key; el._h = r.html }
    old.delete(r.key);
    const want = prev ? prev.nextElementSibling : box.firstElementChild;
    if (want !== el) box.insertBefore(el, want);
    prev = el;
  }
  for (const c of old.values()) c.remove();
}

// ---------- comments (140 characters, checked by the database) ----------
const CMAX = 140;
function cmLine(c) {
  const mine = c.user_id === uid;
  const tag = c.status === 'held' ? ' <em class="cm-tag">waiting for your teacher</em>' : c.status === 'blocked' ? ' <em class="cm-tag bad">not posted</em>' : c.status === 'hidden' ? ' <em class="cm-tag">hidden by your teacher</em>' : '';
  return `<p class="${c.status !== 'visible' ? 'cm-dim' : ''}"><b>${esc(mine && role === 'student' ? 'You' : c.name || 'Student')}</b> ${esc(c.body)}${tag}</p>`;
}
function renderComments(el, open) {
  const id = el.dataset.k;
  let box = el.querySelector('.cm');
  if (!box) { box = document.createElement('div'); box.className = 'cm'; box.innerHTML = '<div class="cm-list"></div>'; el.appendChild(box) }
  const list = comments.filter(c => c.submission_id === id && (c.status === 'visible' || c.user_id === uid || role === 'teacher'));
  const shown = role === 'teacher' ? list.filter(c => c.status === 'visible') : list;
  setHtml(box.querySelector('.cm-list'), shown.length ? shown.map(cmLine).join('') : (open ? '<p class="cm-none">No comments yet. Be the first to say something kind.</p>' : ''));
  let f = box.querySelector('.cm-form');
  if (open && !f) {
    box.insertAdjacentHTML('beforeend', `<form class="cm-form" novalidate><input maxlength="${CMAX}" aria-label="Add a comment" placeholder="Say something kind…" autocomplete="off"><span class="cm-n">${CMAX}</span><button type="submit" class="small">Post</button><div class="cm-msg" aria-live="polite"></div></form>`);
  } else if (!open && f) f.remove();
  box.hidden = !open && !shown.length;
  const n = comments.filter(c => c.submission_id === id && c.status === 'visible').length;
  let tg = el.querySelector('.cm-toggle');
  if (!tg) { el.insertAdjacentHTML('beforeend', '<button type="button" class="cm-toggle" aria-label="Comments"></button>'); tg = el.querySelector('.cm-toggle') }
  tg.hidden = box.hidden; tg.innerHTML = `💬<small>${n || ''}</small>`;
}

let justPosted = null; // { title, kind, url } right after a student posts
function postedCard() {
  if (!justPosted || role !== 'student') return '';
  const j = justPosted, canva = j.kind === 'canva';
  return `<div class="posted" role="status"><h3>✅ Posted! "${esc(j.title)}" is in.</h3>${canva
    ? `<p>Your video is first on the wall below. Tap <b>Play</b> and watch a few seconds to check it works.</p>
       <p class="warn"><b>Does it say "We can't show this page"?</b> Then your Canva video is still private. In Canva, click <b>Share</b>, set access to <b>Anyone with the link</b> and <b>Can view</b>. You don't need to post again; just come back and it will play.</p>`
    : `<p>Your video is first on the wall below. Tap play to check it works.</p>`}
    <div class="acts">${canva ? `<a class="btn ghost small" href="${esc(j.url)}" target="_blank" rel="noopener noreferrer">Open my link in Canva ↗</a>` : ''}<button type="button" class="small" data-postok>It plays ✓</button></div></div>`;
}
function boardItems() {
  const tid = $('#btopic').value, t = topics.find(x => x.id === tid);
  const mine = subs.filter(s => s.user_id === uid && s.topic_id === tid);
  if (!t) return { t, items: [], lock: '', unlocked: false };
  if (role === 'teacher') {
    return { t, unlocked: true, items: subs.filter(s => s.topic_id === tid),
      lock: `<p class="hint" style="margin-top:12px">Teacher view: you see every video. Students see classmates' videos ${t.shared ? 'now, once they post their own' : 'only after you open sharing for this topic'}.</p>` };
  }
  if (!t.shared) return { t, unlocked: false, items: mine,
    lock: `<div class="lock"><h3>The class wall is still in the darkroom</h3><p>Your teacher hasn't opened this topic for sharing yet. You can see your own video here, and classmates' videos will appear once sharing is open.</p>${mine.length ? '' : '<a class="btn" href="#submit">Post your video</a>'}</div>${mine.length ? '<p class="sub">Your video</p>' : ''}` };
  if (!mine.length) return { t, unlocked: false, items: [],
    lock: `<div class="lock"><h3>Post yours to see the wall</h3><p>Sharing is open for this topic. Once you post your own video, your classmates' videos will appear here.</p><a class="btn" href="#submit">Post your video</a></div>` };
  return { t, unlocked: true, items: subs.filter(s => s.topic_id === tid), lock: '' };
}

function stickerHtml(id) {
  const rs = reactions.filter(r => r.submission_id === id);
  return STICKERS.map(e => {
    const n = rs.filter(r => r.emoji === e).length, me = rs.some(r => r.emoji === e && r.user_id === uid);
    return `<button type="button" data-stk="${esc(id)}" data-e="${e}" aria-pressed="${me}" aria-label="${e} sticker, ${n}">${e}${n ? `<small>${n}</small>` : ''}</button>`;
  }).join('');
}

function renderBoard() {
  let { t, items, lock, unlocked } = boardItems();
  if (justPosted) items = [...items.filter(s => s.user_id === uid), ...items.filter(s => s.user_id !== uid)];
  for (const it of items) if (it.kind === 'canva' && isCanvaShort(it.url) && !expanded.has(it.url) && !expanding.has(it.url)) {
    expanding.add(it.url); expandCanva(it.url).then(x => { if (x !== it.url) renderBoard() });
  }
  $('#btitle').textContent = t ? t.title : 'Class wall';
  $('#lockmsg').innerHTML = postedCard() + lock;
  const emptyMsg = (role !== 'teacher' && lock) ? '' : `<div class="empty" style="grid-column:1/-1">${t ? 'No videos for this topic yet.' : 'No topics yet.'}</div>`;
  patch($('#wall'), items.map(it => ({ key: it.id, html: `<article class="tile" style="--r:${tilt(it.id)}deg">${screen(it)}<div class="meta"><b>${esc(it.title)}</b><span>${esc(it.name)} · ${esc(fmtTime(it.created_at))}</span><button type="button" class="expand" data-expand>▶ Watch full screen</button>${it.on_wall ? '' : `<span class="flag soft">${role === 'teacher' ? 'Kept off the class wall' : 'Your teacher kept this one off the class wall'}</span>`}</div><div class="stk"></div></article>` })), emptyMsg);
  for (const el of $$('#wall .tile')) el.querySelector('.stk').innerHTML = unlocked && subs.find(x => x.id === el.dataset.k)?.on_wall ? stickerHtml(el.dataset.k) : '';
  for (const el of $$('#wall .tile')) renderComments(el, unlocked && subs.find(x => x.id === el.dataset.k)?.on_wall);
  $('#watchnote').hidden = role !== 'student';
  $('#watchall').hidden = items.length < 2;
  if (!$('#v-board').hidden) { setFeed(feedOn() && items.length > 0); observeFeed() }
}

let tPending = false;
function renderTeacher() {
  if (role !== 'teacher') return;
  $('#noteacher').hidden = isTeacher; $('#tmain').hidden = !isTeacher;
  const c = curClass();
  $('#classcard').innerHTML = c ? `<div class="lab" style="color:var(--rec);font-weight:600;font-size:14px">Class code for ${esc(c.name)}</div>
    <div class="bigcode">${esc(c.code)}</div>
    <p class="hint">Students go to <b>vidflipclass.github.io</b>, tap "I'm a student" and enter this code.</p>
    <div class="acts"><button class="ghost small" data-newcode="${esc(c.id)}">Make a new code</button><button class="ghost small" data-delclass="${esc(c.id)}">Delete class</button></div>`
    : `<h2 style="font-size:22px">No classes yet</h2><p class="hint">Create your first class to get a code for students.</p>`;
  $('#tclass').hidden = !c;
  if (!c) return;
  if (document.activeElement?.matches?.('[data-note]')) { tPending = true; return }
  tPending = false;
  const tid = $('#ttopic').value;
  const items = subs.filter(it => !tid || it.topic_id === tid);
  $('#s-total').textContent = items.length;
  $('#s-rev').textContent = items.filter(it => reviews[it.id]?.reviewed).length;
  $('#s-stu').textContent = roster.length;
  patch($('#tlist'), items.map(it => {
    const r = reviews[it.id] || {};
    return { key: it.id, html: `<div class="trow">${screen(it)}<div>
    <b style="font:700 19px 'Josefin Sans',sans-serif">${esc(it.title)}</b>
    <div class="hint">${esc(it.name)} · ${esc(topicName(it.topic_id))} · ${esc(fmtTime(it.created_at))} · ${it.kind === 'file' ? 'Uploaded file' : it.kind === 'canva' ? 'Canva link' : 'Web link'}</div>
    <div>${it.wall_request === 'private' ? '<span class="flag">Student would rather it not be shared</span> ' : it.wall_request === 'share' ? '<span class="flag soft">Student would like it shared</span> ' : ''}<span class="pill ${it.on_wall ? 'on' : 'closed'}">${it.on_wall ? 'On the class wall' : 'Kept off the class wall'}</span></div>
    ${it.kind !== 'file' ? `<div class="hint" style="overflow-wrap:anywhere"><a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${esc(it.url)}</a></div>` : ''}
    ${stickerSummary(it.id)}
    ${teacherComments(it.id)}
    <label for="n-${esc(it.id)}">Private note</label><textarea id="n-${esc(it.id)}" data-note="${esc(it.id)}" placeholder="Feedback or a grade, only you see this">${esc(r.note || '')}</textarea>
    <div class="acts"><label class="check"><input type="checkbox" data-rev="${esc(it.id)}" ${r.reviewed ? 'checked' : ''}>Reviewed</label>
    <button class="small ${it.on_wall ? 'ghost' : ''}" data-wall="${esc(it.id)}">${it.on_wall ? 'Keep off class wall' : 'Include on class wall'}</button>
    <button class="ghost small" data-del="${esc(it.id)}">Delete</button></div></div>
    <details class="an" data-an="${esc(it.id)}"><summary></summary><div></div></details></div>` };
  }), '<div class="empty">No submissions yet.</div>');
  for (const d of $$('#tlist details.an')) renderWatch(d);
  $('#topics').innerHTML = topics.length ? topics.map(t => {
    const n = subs.filter(i => i.topic_id === t.id).length;
    return `<div><span><b>${esc(t.title)}</b><br><span class="pill ${t.open ? 'on' : 'closed'}">Posting ${t.open ? 'open' : 'closed'}</span> <span class="pill ${t.shared ? 'on' : ''}">Sharing ${t.shared ? 'on' : 'off'}</span><br><span class="hint">${n} video${n === 1 ? '' : 's'}${(() => { const p = subs.filter(i => i.topic_id === t.id && i.wall_request === 'private' && i.on_wall).length; return p ? ` · <b style="color:#ffab9e">${p} asked not to be shared</b>` : '' })()}</span></span>
    <span class="acts" style="margin:0"><button class="small ${t.shared ? 'ghost' : 'rec'}" data-share="${esc(t.id)}">${t.shared ? 'Stop sharing' : 'Open for sharing'}</button><button class="ghost small" data-toggle="${esc(t.id)}">${t.open ? 'Close posting' : 'Reopen posting'}</button><button class="ghost small" data-deltopic="${esc(t.id)}">Delete</button></span></div>`;
  }).join('') : '<p class="hint">No topics yet. Add one above.</p>';
  $('#roster').innerHTML = roster.length ? roster.map(m => `<div><span>${esc(m.name)}<br><span class="hint">Joined ${esc(fmtTime(m.joined_at))} · ${shownPins[m.user_id] ? `<b class="newpin">New PIN: ${esc(shownPins[m.user_id])}</b>` : pinStatus[m.user_id] ? 'PIN set' : 'No PIN yet'}</span></span><span class="acts" style="margin:0"><button class="ghost small" data-pinreset="${esc(m.user_id)}">${pinStatus[m.user_id] ? 'Reset PIN' : 'Make PIN'}</button>${holds.some(h => h.user_id === m.user_id && h.held) ? `<button class="small" data-hold="0" data-u="${esc(m.user_id)}">Allow comments</button>` : `<button class="ghost small" data-hold="1" data-u="${esc(m.user_id)}">Hold comments</button>`}<button class="ghost small" data-kick="${esc(m.user_id)}">Remove</button></span></div>`).join('')
    : `<p class="hint">No students yet. Share the code <span class="code">${esc(c.code)}</span>.</p>`;
  renderParticipation(items);
  renderSafety();
  renderEnd();
}

// ---------- class channel: play every included video in order, looping (teacher) ----------
const ch = { list: [], i: 0, timer: null, tick: null, paused: false, start: 0, len: 0, left: 0, idle: null, lock: null };
function chList() {
  const tid = $('#ttopic').value, order = new Map(topics.map((t, i) => [t.id, i]));
  return subs.filter(s => s.on_wall && (!tid || s.topic_id === tid) && (s.kind === 'file' ? s.storage_path : canvaEmbed(s.url) || s.kind === 'link'))
    .filter(s => !$('#chskipcanva').checked || s.kind === 'file')
    .sort((a, b) => (order.get(a.topic_id) ?? 0) - (order.get(b.topic_id) ?? 0) || a.created_at.localeCompare(b.created_at));
}
async function chOpen() {
  ch.list = chList(); ch.i = 0; ch.paused = false;
  $('#channel').hidden = false; document.body.style.overflow = 'hidden';
  const el = $('#channel');
  try { await (el.requestFullscreen?.() || el.webkitRequestFullscreen?.()) } catch { }
  try { ch.lock = await navigator.wakeLock?.request('screen') } catch { }
  chWake(); chPlay();
}
function chClose() {
  chStop(); $('#chstage').innerHTML = ''; $('#channel').hidden = true; document.body.style.overflow = '';
  if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen?.() || document.webkitExitFullscreen?.())?.catch?.(() => { });
  ch.lock?.release?.().catch(() => { }); ch.lock = null;
}
function chStop() { clearTimeout(ch.timer); clearInterval(ch.tick); ch.timer = ch.tick = null }
function chGo(d) { if (!ch.list.length) return; ch.i = (ch.i + d + ch.list.length) % ch.list.length; if (ch.i === 0) ch.list = chList().length ? chList() : ch.list; chPlay() }
async function chPlay() {
  chStop(); $('#chpause').textContent = '⏸'; ch.paused = false;
  const stage = $('#chstage'), s = ch.list[ch.i];
  if (!s) { stage.innerHTML = '<div class="ch-empty">No videos on the class wall for this topic yet.<br>Videos you include on the class wall will play here.</div>'; $('#chcap').innerHTML = ''; return }
  $('#chcap').innerHTML = `<b>${esc(s.title)}</b><span>${esc(s.name)} · ${ch.i + 1} of ${ch.list.length}</span>`;
  $('#chprog').style.width = '0';
  if (s.kind === 'file') {
    await signedUrls([s.storage_path]);
    const u = urlCache.get(s.storage_path)?.url;
    if (!u) { ch.timer = setTimeout(() => chGo(1), 1500); return }
    stage.innerHTML = '';
    const v = document.createElement('video');
    v.src = u; v.playsInline = true; v.autoplay = true; v.controls = false; v.preload = 'auto';
    v.onended = () => chGo(1);
    v.onerror = () => { ch.timer = setTimeout(() => chGo(1), 1500) };
    v.ontimeupdate = () => { if (v.duration) $('#chprog').style.width = (100 * v.currentTime / v.duration) + '%' };
    stage.appendChild(v);
    v.play().catch(() => { v.muted = true; v.play().catch(() => { }); stage.insertAdjacentHTML('beforeend', '<div class="ch-tap">Muted by the browser. Tap anywhere for sound.</div>') });
  } else {
    const emb = canvaEmbed(s.url);
    stage.innerHTML = emb ? `<iframe src="${esc(emb)}" allow="autoplay; fullscreen" allowfullscreen title="${esc(s.title)}"></iframe><div class="ch-tap">Canva video: tap ▶ in the player to start it</div>`
      : `<div class="ch-empty">${esc(s.title)}<br><small>This link can't play inside VidFlip.</small></div>`;
    setTimeout(() => stage.querySelector('.ch-tap')?.remove(), 6000);
    chTimed(emb ? +$('#chsecs').value : 5);
  }
}
function chTimed(secs) {
  ch.len = secs * 1000; ch.left = ch.len; ch.start = Date.now();
  ch.timer = setTimeout(() => chGo(1), ch.left);
  ch.tick = setInterval(() => { $('#chprog').style.width = Math.min(100, 100 * (ch.len - ch.left + Date.now() - ch.start) / ch.len) + '%' }, 250);
}
function chPause() {
  const v = $('#chstage video');
  if (!ch.paused) {
    ch.paused = true; $('#chpause').textContent = '▶';
    if (v) v.pause(); else { ch.left -= Date.now() - ch.start; chStop() }
  } else {
    ch.paused = false; $('#chpause').textContent = '⏸';
    if (v) v.play().catch(() => { }); else if (ch.list[ch.i]) { ch.start = Date.now(); ch.timer = setTimeout(() => chGo(1), ch.left); ch.tick = setInterval(() => { $('#chprog').style.width = Math.min(100, 100 * (ch.len - ch.left + Date.now() - ch.start) / ch.len) + '%' }, 250) }
  }
}
function chWake() { $('#channel').classList.remove('idle'); clearTimeout(ch.idle); ch.idle = setTimeout(() => $('#channel').classList.add('idle'), 3500) }
$('#chanbtn').onclick = chOpen;
$('#chexit').onclick = chClose;
$('#chnext').onclick = () => chGo(1);
$('#chprev').onclick = () => chGo(-1);
$('#chpause').onclick = chPause;
$('#chskipcanva').onchange = () => { ch.list = chList(); ch.i = 0; chPlay() };
$('#channel').addEventListener('pointermove', chWake);
$('#channel').addEventListener('pointerdown', e => { chWake(); const v = $('#chstage video'); if (v?.muted && !e.target.closest('.ch-ctl')) { v.muted = false; $('#chstage .ch-tap')?.remove() } });
document.addEventListener('keydown', e => {
  if ($('#channel').hidden) return;
  if (e.key === 'Escape') chClose(); else if (e.key === 'ArrowRight') chGo(1); else if (e.key === 'ArrowLeft') chGo(-1); else if (e.key === ' ') { e.preventDefault(); chPause() } else return;
  chWake();
}, true);
document.addEventListener('visibilitychange', async () => { if (!$('#channel').hidden && document.visibilityState === 'visible' && (!ch.lock || ch.lock.released)) { try { ch.lock = await navigator.wakeLock?.request('screen') } catch { } } });

// ---------- end of class or semester: export links for a downloader ----------
const endPicked = new Set();
const endSeen = new Set();
function endItems() {
  const tid = $('#ttopic').value, order = new Map(topics.map((t, i) => [t.id, i]));
  return subs.filter(s => (!tid || s.topic_id === tid) && (!$('#endwall').checked || s.on_wall))
    .sort((a, b) => (order.get(a.topic_id) ?? 0) - (order.get(b.topic_id) ?? 0) || a.created_at.localeCompare(b.created_at));
}
function renderEnd() {
  if (!$('#endbox').open) return;
  const items = endItems();
  for (const it of items) if (!endSeen.has(it.id)) { endSeen.add(it.id); endPicked.add(it.id) } // new videos start selected
  setHtml($('#endlist'), items.length ? items.map(it => `<li><label class="check" style="margin:0"><input type="checkbox" data-endpick="${esc(it.id)}">
    <span><b>${esc(it.title)}</b> <span class="hint">${esc(it.name)} · ${esc(topicName(it.topic_id))} · ${it.kind === 'file' ? 'uploaded file' : it.kind === 'canva' ? 'Canva' : 'web link'}</span></span></label></li>`).join('')
    : '<li class="hint">No videos to save for this choice.</li>');
  for (const i of $$('#endlist [data-endpick]')) i.checked = endPicked.has(i.dataset.endpick);
}
function cleanCanva(u) {
  try {
    const m = new URL(u).pathname.match(/^\/design\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/(view|watch|edit)\/?$/);
    if (m) return `https://www.canva.com/design/${m[1]}/${m[2]}/view`;
  } catch { }
  return u;
}
async function endRows() {
  const items = endItems().filter(it => endPicked.has(it.id));
  $('#endmsg').textContent = items.length ? 'Getting links…' : 'Pick at least one video.';
  const files = items.filter(i => i.kind === 'file').map(i => i.storage_path), longUrl = new Map();
  if (files.length) {
    const { data } = await sb.storage.from('videos').createSignedUrls(files, 7 * 24 * 3600);
    for (const r of data || []) if (r.signedUrl) longUrl.set(r.path, r.signedUrl);
  }
  const rows = [];
  for (const it of items) {
    let url = it.kind === 'file' ? longUrl.get(it.storage_path) || '' : it.url;
    if (it.kind === 'canva') url = cleanCanva(await expandCanva(url));
    rows.push({ n: rows.length + 1, topic: topicName(it.topic_id), name: it.name, title: it.title, kind: it.kind === 'file' ? 'Uploaded file' : it.kind === 'canva' ? 'Canva' : 'Web link', url, posted: it.created_at });
  }
  return rows;
}
function endFile(name, text, type) {
  const a = document.createElement('a'), c = curClass();
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = `${(c?.name || 'class').replace(/[^\w -]/g, '')} ${name}`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
$('#endbox').addEventListener('toggle', renderEnd);
$('#endwall').onchange = renderEnd;
$('#endall').onclick = () => { endItems().forEach(i => endPicked.add(i.id)); renderEnd() };
$('#endnone').onclick = () => { endItems().forEach(i => endPicked.delete(i.id)); renderEnd() };
$('#endlist').addEventListener('change', e => { const i = e.target.closest('[data-endpick]'); if (i) { if (i.checked) endPicked.add(i.dataset.endpick); else endPicked.delete(i.dataset.endpick) } });
$('#endcopy').onclick = async () => {
  const rows = await endRows(); if (!rows.length) return;
  const text = rows.map(r => r.url).filter(Boolean).join('\n');
  try { await navigator.clipboard.writeText(text); $('#endmsg').textContent = `Copied ${rows.length} link${rows.length === 1 ? '' : 's'}, in order. Paste them into VidGetGo.` }
  catch { endFile('video links.txt', text, 'text/plain'); $('#endmsg').textContent = 'Your browser blocked copying, so the list was downloaded as a .txt file instead.' }
};
$('#endtxt').onclick = async () => {
  const rows = await endRows(); if (!rows.length) return;
  endFile('video links.txt', rows.map(r => r.url).filter(Boolean).join('\r\n') + '\r\n', 'text/plain');
  $('#endmsg').textContent = `Saved ${rows.length} link${rows.length === 1 ? '' : 's'}, one per line.`;
};
$('#endcsv').onclick = async () => {
  const rows = await endRows(); if (!rows.length) return;
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  endFile('videos.csv', '﻿' + [['Order', 'Topic', 'Student', 'Title', 'Type', 'Link', 'Posted'].map(q).join(','), ...rows.map(r => [r.n, r.topic, r.name, r.title, r.kind, r.url, fmtTime(r.posted)].map(q).join(','))].join('\r\n'), 'text/csv');
  $('#endmsg').textContent = `Saved a CSV of ${rows.length} video${rows.length === 1 ? '' : 's'}.`;
};
async function endTopics(field, label) {
  const ids = topics.filter(t => t[field]).map(t => t.id);
  if (!ids.length) { $('#endmsg').textContent = `Every topic is already ${label}.`; return }
  const { error } = await sb.from('topics').update({ [field]: false }).in('id', ids);
  if (error) { $('#endmsg').textContent = 'Could not change the topics. Try again.'; return }
  topics.forEach(t => { if (ids.includes(t.id)) t[field] = false });
  $('#endmsg').textContent = `Done: ${ids.length} topic${ids.length === 1 ? '' : 's'} ${label}.`;
  renderTeacher(); renderBoard();
}
$('#endclose').onclick = () => endTopics('open', 'closed for posting');
$('#endunshare').onclick = () => endTopics('shared', 'no longer shared');

// ---------- participation (teacher view) ----------
function teacherComments(subId) {
  const cs = comments.filter(c => c.submission_id === subId);
  if (!cs.length) return '<div class="hint">Comments: none yet</div>';
  const label = { visible: '', held: '<span class="flag soft">Held for you</span>', blocked: '<span class="flag">Blocked by the filter</span>', hidden: '<span class="flag soft">Hidden</span>' };
  return `<details class="tcm"${cs.some(c => c.status === 'held' || c.status === 'blocked') ? ' open' : ''}><summary>Comments (${cs.filter(c => c.status === 'visible').length} showing${cs.length > cs.filter(c => c.status === 'visible').length ? `, ${cs.length - cs.filter(c => c.status === 'visible').length} not showing` : ''})</summary>
    ${cs.map(c => `<div class="tcm-row ${c.status}"><div><b>${esc(c.name || 'Student')}</b> ${esc(c.body)} ${label[c.status] || ''}${c.matched ? ` <span class="hint">matched "${esc(c.matched)}"</span>` : ''}<br><span class="hint">${esc(fmtTime(c.created_at))}</span></div>
      <span class="acts" style="margin:0">${c.status === 'visible' ? `<button class="ghost small" data-cmset="hidden" data-cm="${esc(c.id)}">Hide</button>` : `<button class="small" data-cmset="visible" data-cm="${esc(c.id)}">${c.status === 'blocked' ? 'Allow anyway' : c.status === 'held' ? 'Approve' : 'Show'}</button>`}<button class="ghost small" data-cmdel="${esc(c.id)}">Delete</button></span></div>`).join('')}</details>`;
}
function renderSafety() {
  const flagged = holds.filter(h => h.held);
  const pending = comments.filter(c => c.status === 'held').length;
  setHtml($('#safety'), flagged.length || pending
    ? `${flagged.map(h => { const tries = comments.filter(c => c.user_id === h.user_id && c.status === 'blocked'); const waiting = comments.filter(c => c.user_id === h.user_id && c.status === 'held').length;
        return `<div class="flagrow"><div><b>${esc(nameOf(h.user_id))}</b> <span class="flag">Comments on hold</span><br>
          <span class="hint">${h.strikes ? `${h.strikes} blocked comment${h.strikes === 1 ? '' : 's'}` : 'Held by you'}${waiting ? ` · ${waiting} waiting for approval` : ''}</span>
          ${tries.slice(-3).map(c => `<div class="hint">Tried: "${esc(c.body)}" <span>(matched "${esc(c.matched || '')}")</span></div>`).join('')}</div>
          <button class="small" data-hold="0" data-u="${esc(h.user_id)}">Clear for posting</button></div>` }).join('')}
       ${pending && !flagged.length ? `<p class="hint">${pending} comment${pending === 1 ? '' : 's'} waiting for approval below.</p>` : ''}`
    : '<p class="hint">All clear. No students are on hold.</p>');
}
const nameOf = id => roster.find(m => m.user_id === id)?.name || (id === uid ? 'You (teacher)' : 'Removed student');
function stickerSummary(subId) {
  const rs = reactions.filter(r => r.submission_id === subId);
  if (!rs.length) return '<div class="hint stk-who">Stickers: none yet</div>';
  const by = {};
  for (const r of rs) (by[r.emoji] ||= []).push(nameOf(r.user_id));
  return `<div class="hint stk-who">Stickers: ${STICKERS.filter(e => by[e]).map(e => `<span>${e} ${by[e].map(esc).join(', ')}</span>`).join(' · ')}</div>`;
}
function participation(items) {
  const ids = new Set(items.map(i => i.id));
  const rs = reactions.filter(r => ids.has(r.submission_id)), vs = views.filter(v => ids.has(v.submission_id));
  return roster.map(m => {
    const mine = items.filter(i => i.user_id === m.user_id);
    const myViews = vs.filter(v => v.viewer_id === m.user_id);
    const given = rs.filter(r => r.user_id === m.user_id);
    const got = rs.filter(r => mine.some(i => i.id === r.submission_id) && r.user_id !== m.user_id);
    return { m, posted: mine.length, watched: new Set(myViews.map(v => v.submission_id)).size,
      secs: myViews.reduce((a, v) => a + (v.watched_seconds || 0), 0), given, got,
      said: comments.filter(c => c.user_id === m.user_id && ids.has(c.submission_id) && c.status === 'visible').length,
      tried: comments.filter(c => c.user_id === m.user_id && ids.has(c.submission_id) && c.status === 'blocked').length,
      people: new Set(given.map(r => subs.find(s => s.id === r.submission_id)?.user_id).filter(x => x && x !== m.user_id)).size };
  }).sort((a, b) => a.m.name.localeCompare(b.m.name));
}
function renderParticipation(items) {
  const rows = participation(items);
  setHtml($('#part'), rows.length ? `<div class="ptable" role="table">
    <div class="ph" role="row"><span>Student</span><span>Posted</span><span>Videos watched</span><span>Watch time</span><span>Stickers given</span><span>Stickers received</span><span>Comments</span></div>
    ${rows.map(r => {
      const detail = r.given.length ? r.given.slice().sort((a, b) => (a.created_at || '').localeCompare(b.created_at || '')).map(g => {
        const s = subs.find(x => x.id === g.submission_id);
        return `<li>${g.emoji} to <b>${esc(s ? nameOf(s.user_id) : '?')}</b> on "${esc(s?.title || '')}"${g.created_at ? ` <span class="hint">${esc(fmtTime(g.created_at))}</span>` : ''}</li>`;
      }).join('') : '<li class="hint">No stickers given yet.</li>';
      return `<details class="prow"><summary role="row"><span><b>${esc(r.m.name)}</b></span><span>${r.posted ? '✓ ' + r.posted : '<span class="flag">not yet</span>'}</span><span>${r.watched} of ${items.filter(i => i.on_wall && i.user_id !== r.m.user_id).length}</span><span>${mmss(r.secs)}</span><span>${r.given.length}${r.people ? ` <span class="hint">to ${r.people} classmate${r.people === 1 ? '' : 's'}</span>` : ''}</span><span>${r.got.length}</span><span>${r.said}${r.tried ? ` <span class="flag">${r.tried} blocked</span>` : ''}</span></summary><ul>${detail}</ul></details>`;
    }).join('')}</div>` : '<p class="hint">No students yet.</p>');
}
function participationCsv() {
  const tid = $('#ttopic').value, items = subs.filter(it => !tid || it.topic_id === tid);
  const q = v => `"${String(v).replace(/"/g, '""')}"`;
  const lines = [['Student', 'Videos posted', 'Classmate videos watched', 'Watch time (seconds)', 'Stickers given', 'Classmates given stickers', 'Stickers received', 'Comments posted', 'Comments blocked', 'Sticker detail', 'Comments'].map(q).join(',')];
  for (const r of participation(items)) lines.push([r.m.name, r.posted, r.watched, Math.round(r.secs), r.given.length, r.people, r.got.length, r.said, r.tried,
    r.given.map(g => { const s = subs.find(x => x.id === g.submission_id); return `${g.emoji} to ${s ? nameOf(s.user_id) : '?'} (${s?.title || ''})` }).join('; '),
    comments.filter(c => c.user_id === r.m.user_id && items.some(i => i.id === c.submission_id)).map(c => `[${c.status}] ${c.body}`).join(' | ')].map(q).join(','));
  const c = curClass(), a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' }));
  a.download = `${(c?.name || 'class').replace(/[^\w -]/g, '')} participation${tid ? ' - ' + topicName(tid).replace(/[^\w -]/g, '') : ''}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- watch tracking (teacher view) ----------
const mmss = x => { x = Math.max(0, Math.round(x || 0)); return `${Math.floor(x / 60)}:${String(x % 60).padStart(2, '0')}` };
const HOW = { watching: 'still watching', paused: 'paused', finished: 'watched to the end', scrolled: 'scrolled away', left: 'left the page', opened_outside: 'opened it in Canva' };
function renderWatch(d) {
  const id = d.dataset.an, it = subs.find(s => s.id === id), vs = views.filter(v => v.submission_id === id);
  const people = new Set(vs.map(v => v.viewer_id)).size;
  let sum;
  if (!vs.length) sum = 'Watch activity: no views yet';
  else if (it?.kind === 'file') {
    const dur = vs.find(v => v.duration_seconds)?.duration_seconds;
    const avg = vs.reduce((a, v) => a + (v.watched_seconds || 0), 0) / vs.length;
    sum = `Watch activity: ${people} viewer${people === 1 ? '' : 's'} · average ${mmss(avg)}${dur ? ` of ${mmss(dur)}` : ''}`;
  } else sum = `Watch activity: ${people} viewer${people === 1 ? '' : 's'}`;
  const rows = vs.map(v => {
    let watched, where;
    if (v.kind === 'file') {
      const pct = v.duration_seconds ? Math.min(100, Math.round(100 * v.watched_seconds / v.duration_seconds)) : null;
      watched = `${mmss(v.watched_seconds)}${v.duration_seconds ? ` of ${mmss(v.duration_seconds)} (${pct}%)` : ''}${pct != null ? `<div class="bar2"><i style="width:${pct}%"></i></div>` : ''}`;
      const skips = (v.skips || []).map(k => `${k.to > k.from ? 'skipped' : 'went back'} ${mmss(k.from)} → ${mmss(k.to)}`).join('<br>');
      where = `${v.ended_how === 'finished' ? 'Reached the end' : `Stopped at ${mmss(v.last_position)}, ${HOW[v.ended_how] || v.ended_how}`}${skips ? `<br><span class="hint">${skips}</span>` : ''}`;
    } else if (v.ended_how === 'opened_outside') {
      watched = '<span class="hint">Not visible</span>'; where = 'Opened it in Canva (Canva doesn\'t share watch time)';
    } else {
      watched = `${mmss(v.watched_seconds)} with the player open`;
      where = `${HOW[v.ended_how] || v.ended_how}<br><span class="hint">Canva player: pauses and skips can't be seen</span>`;
    }
    return `<tr><td>${esc(v.viewer_name)}<br><span class="hint">${esc(fmtTime(v.started_at))}</span></td><td>${watched}</td><td>${where}</td></tr>`;
  }).join('');
  d.querySelector('summary').textContent = sum;
  const body = vs.length ? `<table><thead><tr><th>Viewer</th><th>Watched</th><th>Where they stopped</th></tr></thead><tbody>${rows}</tbody></table>${it?.kind !== 'file' ? '<p class="hint">Canva videos play inside Canva\'s own player, so VidFlip can only see how long the player was open and when the student scrolled away, not pauses or skips. Uploaded files show exact times.</p>' : ''}`
    : '<p class="hint">Nobody has watched this video on the class wall yet.</p>';
  setHtml(d.querySelector('div'), body);
}

// One tracking record per student, per video, per page visit. Students' own videos and the teacher aren't tracked.
const tracks = new Map();
function track(subId) {
  if (role !== 'student') return null;
  const s = subs.find(x => x.id === subId);
  if (!s || s.user_id === uid) return null;
  let t = tracks.get(subId);
  if (!t) { t = { s, rowId: null, creating: null, watched: 0, lastT: null, pos: 0, dur: null, skips: [], how: 'watching', dirty: false, openAt: null }; tracks.set(subId, t) }
  return t;
}
function ensureRow(t, kind) {
  if (t.rowId || t.creating) return;
  t.creating = sb.from('views').insert({ submission_id: t.s.id, kind }).select('id').single()
    .then(({ data }) => { t.rowId = data?.id || null; t.creating = null; t.dirty = true; flush(t) });
}
function canvaTime(t) { if (t.openAt) { t.watched += (Date.now() - t.openAt) / 1000; t.openAt = Date.now() } }
function flush(t, keepalive) {
  if (!t.rowId || !t.dirty) return;
  t.dirty = false;
  if (t.s.kind !== 'file') canvaTime(t);
  const body = { watched_seconds: Math.min(86400, +t.watched.toFixed(1)), last_position: t.s.kind === 'file' ? +t.pos.toFixed(1) : null,
    duration_seconds: t.dur && isFinite(t.dur) ? +t.dur.toFixed(1) : null, ended_how: t.how, skips: t.skips.slice(-200) };
  if (keepalive) {
    fetch(`${SUPABASE_URL}/rest/v1/views?id=eq.${t.rowId}`, { method: 'PATCH', keepalive: true,
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${session?.access_token}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify(body) }).catch(() => { });
  } else sb.from('views').update(body).eq('id', t.rowId).then(() => { });
}
const subOf = el => el.closest('[data-k]')?.dataset.k;
document.addEventListener('play', e => {
  if (e.target.tagName !== 'VIDEO') return; const t = track(subOf(e.target)); if (!t) return;
  t.how = 'watching'; t.pending = null; t.lastT = e.target.currentTime; t.dur = e.target.duration; t.dirty = true; ensureRow(t, 'file');
}, true);
document.addEventListener('timeupdate', e => {
  const v = e.target; if (v.tagName !== 'VIDEO' || v.paused) return; const t = tracks.get(subOf(v)); if (!t) return;
  const now = v.currentTime;
  if (t.lastT != null && !v.seeking) { const d = now - t.lastT; if (d > 0 && d < 1.5) t.watched += d }
  t.lastT = now; t.pos = now; t.dur = v.duration; t.dirty = true;
}, true);
document.addEventListener('seeking', e => {
  const v = e.target; if (v.tagName !== 'VIDEO') return; const t = tracks.get(subOf(v)); if (!t) return;
  const from = t.lastT ?? t.pos, to = v.currentTime;
  if (Math.abs(to - from) >= 2) t.skips.push({ from: +from.toFixed(1), to: +to.toFixed(1) });
  t.lastT = to; t.pos = to; t.dirty = true;
}, true);
document.addEventListener('pause', e => {
  const v = e.target; if (v.tagName !== 'VIDEO' || v.ended) return; const t = tracks.get(subOf(v)); if (!t) return;
  t.how = t.pending || 'paused'; t.pending = null; t.pos = v.currentTime; t.dirty = true; flush(t);
}, true);
document.addEventListener('ended', e => {
  const v = e.target; if (v.tagName !== 'VIDEO') return; const t = tracks.get(subOf(v)); if (!t) return;
  t.how = 'finished'; t.pos = v.duration || v.currentTime; t.dirty = true; flush(t);
}, true);
function leaveAll(how, keepalive) {
  for (const t of tracks.values()) {
    const v = document.querySelector(`#wall [data-k="${t.s.id}"] video`);
    const playing = t.s.kind === 'file' ? !!v && !v.paused && t.how === 'watching' : !!t.openAt;
    if (playing && v) t.pos = v.currentTime;
    if (!playing) continue;
    if (t.s.kind !== 'file') { canvaTime(t); t.openAt = null }
    t.how = how; t.dirty = true; flush(t, keepalive);
  }
}
addEventListener('pagehide', () => leaveAll('left', true));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') leaveAll('left', true) });
addEventListener('hashchange', () => { if ((location.hash || '').slice(1) !== 'board') { if (justPosted) { justPosted = null; feedPref = null } leaveAll('left'); $$('#wall video').forEach(v => v.pause()) } });
setInterval(() => { for (const t of tracks.values()) if (t.how === 'watching') { t.dirty = true; flush(t) } }, 10000);

function render() {
  renderChrome();
  fillTopicSelects();
  if (role === 'student') { renderTopicCard(); renderMine() }
  renderBoard();
  renderTeacher();
  const cur = VIEWS.find(s => !$('#v-' + s).hidden);
  for (const a of $$('nav a')) a.dataset.v === cur ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
}

// ---------- feed: one video per screen, on phones and computers ----------
function setFeed(on) {
  const b = $('#v-board'), was = b.classList.contains('feed');
  b.classList.toggle('feed', on);
  document.body.style.overflow = on ? 'hidden' : '';
  if (on !== was) updateCount();
}
function feedIndex() { const w = $('#wall'); return w.clientHeight ? Math.round(w.scrollTop / w.clientHeight) : 0 }
function goTo(i, smooth = true) {
  const tiles = $$('#wall .tile'); if (!tiles.length) return;
  i = Math.max(0, Math.min(tiles.length - 1, i));
  $('#wall').scrollTo({ top: i * $('#wall').clientHeight, behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto' });
}
function updateCount() {
  const n = $$('#wall .tile').length;
  $('#fcount').textContent = $('#v-board').classList.contains('feed') && n ? `${Math.min(n, feedIndex() + 1)} of ${n}` : '';
}
$('#wall').addEventListener('scroll', () => { if ($('#v-board').classList.contains('feed')) updateCount() }, { passive: true });
$('#fnext').onclick = () => goTo(feedIndex() + 1);
$('#fprev').onclick = () => goTo(feedIndex() - 1);
$('#fgrid').onclick = () => { const k = $$('#wall .tile')[feedIndex()]?.dataset.k; feedPref = false; setFeed(false); if (k) $(`#wall .tile[data-k="${k}"]`)?.scrollIntoView({ block: 'center' }) };
$('#watchall').onclick = () => { feedPref = true; setFeed(true); goTo(0, false); updateCount() };
document.addEventListener('keydown', e => {
  if (!$('#v-board').classList.contains('feed') || $('#v-board').hidden || $('#dlg').open) return;
  if (e.target.closest?.('input,select,textarea')) return;
  if (['ArrowDown', 'PageDown', 'j'].includes(e.key)) { e.preventDefault(); goTo(feedIndex() + 1) }
  else if (['ArrowUp', 'PageUp', 'k'].includes(e.key)) { e.preventDefault(); goTo(feedIndex() - 1) }
  else if (e.key === 'Home') { e.preventDefault(); goTo(0) }
  else if (e.key === 'End') { e.preventDefault(); goTo(1e9) }
  else if (e.key === 'Escape' && !isMobile()) $('#fgrid').click();
});
document.addEventListener('click', e => {
  const x = e.target.closest('[data-expand]'); if (!x) return;
  const tiles = $$('#wall .tile'), i = tiles.indexOf(x.closest('.tile'));
  feedPref = true; setFeed(true); goTo(i, false); updateCount();
});

// Videos fetch their first frame only when they come near the screen.
const lazyIO = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) { e.target.preload = 'metadata'; lazyIO.unobserve(e.target) }
}, { rootMargin: '800px 0px' });
new MutationObserver(() => $$('video[data-lazy]').forEach(v => { v.removeAttribute('data-lazy'); lazyIO.observe(v) }))
  .observe(document.body, { childList: true, subtree: true });

let io = null;
function observeFeed() {
  io?.disconnect();
  io = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (e.intersectionRatio < 0.6) {
        e.target.querySelectorAll('video').forEach(v => { if (!v.paused) { const t = tracks.get(e.target.dataset.k); if (t) t.pending = 'scrolled'; v.pause() } });
        const sc = e.target.querySelector('.screen[data-embed]');
        if (sc?.querySelector('iframe')) unloadEmbed(sc);
      }
    }
  }, { threshold: [0, 0.6] });
  $$('#wall .tile').forEach(t => io.observe(t));
}
function loadEmbed(sc) {
  const f = document.createElement('iframe');
  f.src = sc.dataset.embed; f.allow = 'autoplay; fullscreen'; f.allowFullscreen = true; f.loading = 'lazy';
  f.title = 'Canva video'; f.referrerPolicy = 'strict-origin-when-cross-origin';
  sc.querySelector('[data-play]')?.remove(); sc.appendChild(f);
  const t = track(subOf(sc));
  if (t) { t.openAt = Date.now(); t.how = 'watching'; t.dirty = true; ensureRow(t, 'canva') }
}
function unloadEmbed(sc) {
  sc.querySelector('iframe')?.remove();
  const t = tracks.get(subOf(sc));
  if (t?.openAt) { canvaTime(t); t.openAt = null; t.how = 'scrolled'; t.dirty = true; flush(t) }
  if (!sc.querySelector('[data-play]')) sc.insertAdjacentHTML('beforeend', '<button type="button" class="play" data-play aria-label="Play video"><span class="tri"></span><small>Play video</small></button>');
}

// ---------- student: join and post ----------
let joinMode = 'join';
function setJoinMode(m) {
  joinMode = m; const back = m === 'back';
  $('#jpinlab').textContent = back ? 'Your PIN' : 'Make a 4-digit PIN';
  $('#jpinhint').hidden = back;
  $('#jbtn').textContent = back ? 'Sign back in' : 'Join class';
  $('#jback').textContent = back ? 'New here? Join a class instead' : 'Already joined? Sign back in';
  $('#joinform .dotrec').lastChild.textContent = back ? 'SIGN BACK IN' : 'JOIN YOUR CLASS';
  clearMsg('#jmsg');
}
$('#jback').onclick = () => setJoinMode(joinMode === 'back' ? 'join' : 'back');
$('#joinform').onsubmit = async e => {
  e.preventDefault(); if (busy) return;
  const code = $('#jcode').value.replace(/\s+/g, ''), name = $('#jname').value.trim();
  if (!/^[a-z]+[0-9]{1,2}$/i.test(code) && !/^[A-Z0-9]{6}$/i.test(code)) return msg('#jmsg', 'Class codes are a word and a number, like Apple3.', 'err');
  if (!name) return msg('#jmsg', 'Add your name so your teacher knows who you are.', 'err');
  const pin = $('#jpin').value.trim();
  if (!/^[0-9]{4}$/.test(pin)) return msg('#jmsg', joinMode === 'back' ? 'Enter your 4-digit PIN.' : 'Pick a 4-digit PIN you will remember.', 'err');
  busy = true; joining = true; $('#jbtn').disabled = true;
  try {
    if (role === 'teacher') throw new Error('You are signed in as the teacher. Sign out first to join as a student.');
    if (!session) {
      const { error } = await sb.auth.signInAnonymously();
      if (error) throw new Error(/rate/i.test(error.message) ? 'Too many students joined from this network in the last hour. Ask your teacher to raise the limit, then try again.' : 'Could not start your session. Try again.');
    }
    let data;
    if (joinMode === 'back') {
      const r = await sb.rpc('reclaim_student', { p_code: code, p_name: name, p_pin: pin });
      if (r.error) throw new Error(/No class/.test(r.error.message) ? 'No class has that code. Check it with your teacher.' : /No PIN/.test(r.error.message) ? r.error.message : 'Could not sign you back in. Try again.');
      if (r.data?.error) throw new Error(r.data.error);
      data = r.data;
    } else {
      const r = await sb.rpc('join_class', { p_code: code, p_name: name });
      if (r.error) throw new Error(/No class/.test(r.error.message) ? 'No class has that code. Check it with your teacher.' : 'Could not join the class. Try again.');
      data = r.data;
      await sb.rpc('set_my_pin', { p_pin: pin });
    }
    store.set('vf-name', name);
    store.set('vf-class', data.id);
    $('#jcode').value = ''; $('#jpin').value = ''; clearMsg('#jmsg'); setJoinMode('join');
    joining = false; busy = false;
    await boot();
    location.hash = '#submit'; route();
  } catch (err) { msg('#jmsg', err.message, 'err') }
  finally { busy = false; joining = false; $('#jbtn').disabled = false }
};
$('#jname').value = store.get('vf-name') || '';
$('#joinmore').onclick = () => { location.hash = '#join'; $('#jcode').focus() };

function setMode(m) { mode = m; $('#p-link').hidden = m !== 'link'; $('#p-file').hidden = m !== 'file'; clearMsg('#msg') }
$('#m-file').onclick = () => setMode('file');
$('#m-link').onclick = () => setMode('link');

function pick(f) {
  if (!f) return;
  const ext = (f.name.split('.').pop() || '').toLowerCase();
  if (!['mp4', 'mov', 'webm', 'm4v'].includes(ext) && !/^video\//.test(f.type)) return msg('#msg', 'That file is not a video. Choose an MP4 or MOV file.', 'err');
  if (f.size > MAX) { file = null; return msg('#msg', `This video is ${(f.size / 1048576).toFixed(1)} MB, and uploads are limited to 25 MB. Share it from Canva and paste the link instead.`, 'err') }
  file = f; clearMsg('#msg');
  $('#fname').textContent = `${f.name} · ${(f.size / 1048576).toFixed(1)} MB`;
  const d = $('#drop'); d.querySelector('video')?.remove();
  const v = document.createElement('video'); v.src = URL.createObjectURL(f); v.controls = true; v.playsInline = true; v.muted = true;
  v.addEventListener('click', e => e.stopPropagation()); d.appendChild(v);
}
$('#drop').onclick = () => $('#file').click();
$('#drop').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#file').click() } };
$('#file').onchange = e => pick(e.target.files[0]);
for (const ev of ['dragenter', 'dragover']) $('#drop').addEventListener(ev, e => { e.preventDefault(); $('#drop').classList.add('drag') });
for (const ev of ['dragleave', 'drop']) $('#drop').addEventListener(ev, e => { e.preventDefault(); $('#drop').classList.remove('drag') });
$('#drop').addEventListener('drop', e => pick(e.dataTransfer.files[0]));
$('#topic').onchange = () => { store.set('vf-topic', $('#topic').value); renderTopicCard() };

$('#form').onsubmit = async e => {
  e.preventDefault(); if (busy) return;
  const title = $('#title').value.trim(), topicId = $('#topic').value;
  if (!topicId) return msg('#msg', 'There is no open topic to post to yet.', 'err');
  if (!title) return msg('#msg', 'Give your video a title.', 'err');
  const row = { topic_id: topicId, class_id: classId, title, wall_request: $('#pref').value };
  let uploaded = null;
  busy = true; $('#send').disabled = true;
  try {
    if (mode === 'link') {
      const url = cleanLink($('#url').value).replace(/&amp;/g, '&');
      if (!/^https:\/\/\S+$/.test(url)) throw new Error('Paste the full Canva link. It starts with https://');
      row.kind = isCanva(url) ? 'canva' : 'link'; row.url = row.kind === 'canva' ? await expandCanva(url) : url;
    } else {
      if (!file) throw new Error('Choose a video file first.');
      const ext = (file.name.split('.').pop() || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4';
      const type = ext === 'webm' ? 'video/webm' : ext === 'mov' ? 'video/quicktime' : 'video/mp4';
      const path = `${classId}/${uid}/${crypto.randomUUID()}.${ext}`;
      $('#bar').style.display = 'block'; msg('#msg', `Uploading ${(file.size / 1048576).toFixed(1)} MB… keep this tab open.`, 'ok');
      const { error } = await sb.storage.from('videos').upload(path, file, { contentType: type, upsert: false });
      if (error) throw new Error(/size|large/i.test(error.message) ? 'That file is over 25 MB. Share it from Canva instead.' : /mime|type/i.test(error.message) ? 'That video format could not be stored. Export it as MP4 and try again.' : 'The upload did not go through. Check your connection and try again, or share a Canva link.');
      uploaded = path; row.kind = 'file'; row.storage_path = path;
    }
    const { error } = await sb.from('submissions').insert(row);
    if (error) throw new Error(/row-level|policy/i.test(error.message) ? 'This topic is closed for posting.' : 'Could not save your video. Try again.');
    msg('#msg', `Posted! "${title}" is in. Check the class wall.`, 'ok');
    $('#title').value = ''; $('#url').value = ''; $('#pref').value = ''; file = null; $('#fname').textContent = ''; $('#drop').querySelector('video')?.remove(); $('#file').value = '';
    uploaded = null;
    $('#btopic').value = topicId;
    justPosted = { title, kind: row.kind, url: row.url || '' };
    feedPref = false; // show the grid so the confirmation is visible
    try { await loadClass() } catch (e2) { console.warn(e2) }
    clearMsg('#msg');
    location.hash = '#board'; route(); renderBoard(); scrollTo(0, 0);
  } catch (err) {
    msg('#msg', err.message || 'Something went wrong. Try again.', 'err');
    if (uploaded) sb.storage.from('videos').remove([uploaded]);
  } finally { busy = false; $('#send').disabled = false; $('#bar').style.display = 'none' }
};

// ---------- teacher: sign in, classes, topics, review ----------
async function teacherAuth(signUp) {
  const email = $('#temail').value.trim(), password = $('#tpass').value;
  if (!email || password.length < 8) return msg('#tmsg', 'Enter your email and a password of at least 8 characters.', 'err');
  $('#tin').disabled = $('#tup').disabled = true;
  try {
    if (session?.user?.is_anonymous) await sb.auth.signOut();
    const r = signUp
      ? await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } })
      : await sb.auth.signInWithPassword({ email, password });
    if (r.error) throw r.error;
    if (signUp && !r.data.session) msg('#tmsg', 'Check your email and click the confirmation link, then come back and sign in.', 'ok');
    else { clearMsg('#tmsg'); location.hash = '#teacher' }
  } catch (err) { msg('#tmsg', err.message || 'Could not sign in.', 'err') }
  finally { $('#tin').disabled = $('#tup').disabled = false }
}
$('#tform-auth').onsubmit = e => { e.preventDefault(); teacherAuth(false) };
$('#tup').onclick = () => teacherAuth(true);

$('#cform').onsubmit = async e => {
  e.preventDefault();
  const name = $('#cname').value.trim(); if (!name) return;
  const { data, error } = await sb.from('classes').insert({ name }).select().single();
  if (error) return setStatus('Could not create the class.');
  $('#cname').value = ''; classId = data.id; store.set('vf-class', classId);
  await loadClasses(); await loadClass();
};

$('#topicform').onsubmit = async e => {
  e.preventDefault();
  const title = $('#ntitle').value.trim(); if (!title || !classId) return;
  const { error } = await sb.from('topics').insert({ class_id: classId, title, prompt: $('#nprompt').value.trim() });
  if (error) return setStatus('Could not add the topic.');
  $('#ntitle').value = ''; $('#nprompt').value = '';
  await loadClass();
};

$('#classpick').onchange = async () => { classId = $('#classpick').value; store.set('vf-class', classId); topics = []; subs = []; render(); await loadClass() };
$('#btopic').onchange = () => { $('#ftopic').value = $('#btopic').value; renderBoard() };
$('#ftopic').onchange = () => { $('#btopic').value = $('#ftopic').value; renderBoard(); $('#wall').scrollTop = 0 };
$('#ttopic').onchange = renderTeacher;
$('#signout').onclick = async () => { await sb.auth.signOut(); location.hash = '#' };

let confirmFn = null;
function confirmBox(title, sub, fn, yes = 'Delete') { $('#dtext').textContent = title; $('#dsub').textContent = sub; $('#dyes').textContent = yes; confirmFn = fn; $('#dlg').showModal() }
$('#dno').onclick = () => { confirmFn = null; $('#dlg').close() };
$('#dyes').onclick = async () => { const f = confirmFn; confirmFn = null; $('#dlg').close(); if (f) { try { await f() } catch (e) { setStatus('That did not work. Try again.') } await loadClass() } };

// ---------- light / dark look (remembered on this device) ----------
function paintTheme() {
  const light = document.documentElement.dataset.theme === 'light', b = $('#themebtn');
  b.textContent = light ? '🌙 Dark' : '☀️ Light'; b.setAttribute('aria-label', light ? 'Switch to dark mode' : 'Switch to light mode');
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', light ? '#fffaf1' : '#241a13');
}
$('#themebtn').onclick = () => {
  const light = document.documentElement.dataset.theme !== 'light';
  if (light) document.documentElement.dataset.theme = 'light'; else delete document.documentElement.dataset.theme;
  try { localStorage.setItem('vf-theme', light ? 'light' : 'dark') } catch { }
  paintTheme();
};
paintTheme();

document.addEventListener('input', e => {
  const i = e.target.closest('.cm-form input'); if (!i) return;
  const left = CMAX - i.value.length, n = i.parentElement.querySelector('.cm-n');
  n.textContent = left; n.classList.toggle('low', left <= 20);
});
document.addEventListener('submit', async e => {
  const f = e.target.closest('.cm-form'); if (!f) return;
  e.preventDefault();
  const i = f.querySelector('input'), b = f.querySelector('button'), m = f.querySelector('.cm-msg');
  const body = i.value.trim(), id = f.closest('[data-k]')?.dataset.k;
  if (!body || !id || b.disabled) return;
  if (body.length > CMAX) { m.textContent = `Keep it to ${CMAX} characters.`; m.className = 'cm-msg err'; return }
  b.disabled = true; m.textContent = ''; m.className = 'cm-msg';
  try {
    const { data, error } = await sb.from('comments').insert({ submission_id: id, body }).select().single();
    if (error) throw new Error(/row-level|policy/i.test(error.message) ? 'Comments open once the wall is unlocked for you.' : error.message);
    comments.push(data); i.value = ''; f.querySelector('.cm-n').textContent = CMAX;
    if (data.status === 'blocked') { m.textContent = "That wasn't posted. Keep comments kind. Your teacher can see what was written."; m.className = 'cm-msg err' }
    else if (data.status === 'held') { m.textContent = 'Sent to your teacher to check before classmates see it.'; m.className = 'cm-msg ok' }
    else { m.textContent = 'Posted!'; m.className = 'cm-msg ok'; setTimeout(() => { if (m.textContent === 'Posted!') m.textContent = '' }, 2500) }
    renderBoard(); if (role === 'teacher') renderTeacher();
  } catch (err) { m.textContent = err.message || 'Could not post that. Try again.'; m.className = 'cm-msg err' }
  finally { b.disabled = false }
});
document.addEventListener('click', async e => {
  const ct = e.target.closest('.cm-toggle');
  if (ct) { const t = ct.closest('.tile'); t.classList.toggle('cm-open'); if (t.classList.contains('cm-open')) t.querySelector('.cm-form input')?.focus({ preventScroll: true }); return }
  if (e.target.closest('#partcsv')) { participationCsv(); return }
  const cmset = e.target.closest('[data-cmset]');
  if (cmset) {
    const { error } = await sb.from('comments').update({ status: cmset.dataset.cmset }).eq('id', cmset.dataset.cm);
    if (error) return setStatus('Could not change that comment.');
    const c = comments.find(x => x.id === cmset.dataset.cm); if (c) c.status = cmset.dataset.cmset;
    renderTeacher(); renderBoard(); return;
  }
  const cmdel = e.target.closest('[data-cmdel]');
  if (cmdel) {
    const { error } = await sb.from('comments').delete().eq('id', cmdel.dataset.cmdel);
    if (error) return setStatus('Could not delete that comment.');
    comments = comments.filter(x => x.id !== cmdel.dataset.cmdel); renderTeacher(); renderBoard(); return;
  }
  const pr = e.target.closest('[data-pinreset]');
  if (pr) {
    pr.disabled = true;
    const { data, error } = await sb.rpc('reset_student_pin', { cid: classId, uid: pr.dataset.pinreset });
    pr.disabled = false;
    if (error) return setStatus('Could not reset that PIN.');
    shownPins[pr.dataset.pinreset] = data; pinStatus[pr.dataset.pinreset] = true;
    setStatus('New PIN made. Tell the student in person; it only shows until you leave this page.');
    renderTeacher(); return;
  }
  const hold = e.target.closest('[data-hold]');
  if (hold) {
    const on = hold.dataset.hold === '1', u = hold.dataset.u;
    hold.disabled = true;
    const { error } = await sb.rpc('set_comment_hold', { cid: classId, uid: u, hold: on });
    hold.disabled = false;
    if (error) return setStatus('Could not change that student’s comment setting.');
    const h = holds.find(x => x.user_id === u); if (h) h.held = on; else holds.push({ class_id: classId, user_id: u, held: on, strikes: 0 });
    if (!on) for (const c of comments) if (c.user_id === u && c.status === 'held') c.status = 'visible';
    renderTeacher(); renderBoard(); return;
  }
  if (e.target.closest('[data-postok]')) { justPosted = null; feedPref = null; renderBoard(); route(); return }
  const play = e.target.closest('[data-play]');
  if (play) { loadEmbed(play.closest('.screen')); return }
  const out = e.target.closest('#wall .screen a');
  if (out) {
    const t = track(subOf(out));
    if (t) { if (t.openAt) { canvaTime(t); t.openAt = null } t.how = 'opened_outside'; t.dirty = true; if (t.rowId) flush(t); else ensureRow(t, t.s.kind === 'file' ? 'file' : t.s.kind) }
  }

  const st = e.target.closest('[data-stk]');
  if (st) {
    const id = st.dataset.stk, emoji = st.dataset.e, on = st.getAttribute('aria-pressed') === 'true';
    if (on) reactions = reactions.filter(r => !(r.submission_id === id && r.user_id === uid && r.emoji === emoji));
    else reactions.push({ submission_id: id, user_id: uid, emoji });
    st.closest('.stk').innerHTML = stickerHtml(id);
    const q = on ? sb.from('reactions').delete().match({ submission_id: id, user_id: uid, emoji }) : sb.from('reactions').insert({ submission_id: id, emoji });
    const { error } = await q;
    if (error && !/duplicate/i.test(error.message)) loadClass();
    return;
  }

  const d = e.target.closest('[data-del]');
  if (d) {
    const it = subs.find(s => s.id === d.dataset.del); if (!it) return;
    confirmBox('Delete this video?', 'This removes it from the class wall for everyone.', async () => {
      const { error } = await sb.from('submissions').delete().eq('id', it.id);
      if (error) throw error;
      if (it.storage_path) await sb.storage.from('videos').remove([it.storage_path]);
    });
    return;
  }

  if (role !== 'teacher') return;
  const sh = e.target.closest('[data-share]');
  if (sh) {
    const t = topics.find(x => x.id === sh.dataset.share); if (!t) return;
    sh.disabled = true;
    const { error } = await sb.from('topics').update({ shared: !t.shared }).eq('id', t.id);
    setStatus(error ? 'Could not change sharing.' : t.shared ? 'Sharing stopped.' : 'Sharing is open. Students who posted can now see the wall.');
    await loadClass(); return;
  }
  const wl = e.target.closest('[data-wall]');
  if (wl) {
    const it = subs.find(x => x.id === wl.dataset.wall); if (!it) return;
    wl.disabled = true;
    const { error } = await sb.from('submissions').update({ on_wall: !it.on_wall }).eq('id', it.id);
    setStatus(error ? 'Could not change that video.' : it.on_wall ? 'That video is now kept off the class wall.' : 'That video is back on the class wall.');
    await loadClass(); return;
  }
  const tg = e.target.closest('[data-toggle]');
  if (tg) {
    const t = topics.find(x => x.id === tg.dataset.toggle); if (!t) return;
    await sb.from('topics').update({ open: !t.open }).eq('id', t.id);
    await loadClass(); return;
  }
  const dt = e.target.closest('[data-deltopic]');
  if (dt) {
    const t = topics.find(x => x.id === dt.dataset.deltopic); if (!t) return;
    const paths = subs.filter(s => s.topic_id === t.id && s.storage_path).map(s => s.storage_path);
    confirmBox(`Delete "${t.title}"?`, 'This deletes the topic and every video posted to it.', async () => {
      if (paths.length) await sb.storage.from('videos').remove(paths);
      const { error } = await sb.from('topics').delete().eq('id', t.id); if (error) throw error;
    });
    return;
  }
  const kk = e.target.closest('[data-kick]');
  if (kk) {
    const m = roster.find(x => x.user_id === kk.dataset.kick); if (!m) return;
    confirmBox(`Remove ${m.name}?`, 'They will lose access to this class. Their videos stay until you delete them.', async () => {
      const { error } = await sb.from('members').delete().match({ class_id: classId, user_id: m.user_id }); if (error) throw error;
    }, 'Remove');
    return;
  }
  const nc = e.target.closest('[data-newcode]');
  if (nc) {
    confirmBox('Make a new class code?', 'The old code stops working. Students who already joined stay in the class.', async () => {
      const { error } = await sb.rpc('new_code_for', { cid: nc.dataset.newcode }); if (error) throw error;
      await loadClasses();
    }, 'New code');
    return;
  }
  const dc = e.target.closest('[data-delclass]');
  if (dc) {
    const c = classes.find(x => x.id === dc.dataset.delclass); if (!c) return;
    const paths = subs.filter(s => s.storage_path).map(s => s.storage_path);
    confirmBox(`Delete ${c.name}?`, 'This deletes the class, its topics and every video in it. This cannot be undone.', async () => {
      if (paths.length) await sb.storage.from('videos').remove(paths);
      const { error } = await sb.from('classes').delete().eq('id', c.id); if (error) throw error;
      classId = null; await loadClasses();
    });
  }
});

document.addEventListener('change', async e => {
  const r = e.target.closest('[data-rev]');
  if (r && role === 'teacher') {
    const id = r.dataset.rev;
    reviews[id] = { ...(reviews[id] || { note: '' }), submission_id: id, reviewed: r.checked };
    const { error } = await sb.from('reviews').upsert({ submission_id: id, reviewed: r.checked, note: reviews[id].note || '', updated_at: new Date().toISOString() });
    if (error) setStatus('Could not save.');
    $('#s-rev').textContent = Object.values(reviews).filter(x => x.reviewed && subs.some(s => s.id === x.submission_id && (!$('#ttopic').value || s.topic_id === $('#ttopic').value))).length;
  }
  const n = e.target.closest('[data-note]');
  if (n && role === 'teacher') {
    const id = n.dataset.note, note = n.value.slice(0, 4000);
    reviews[id] = { ...(reviews[id] || { reviewed: false }), submission_id: id, note };
    const { error } = await sb.from('reviews').upsert({ submission_id: id, reviewed: !!reviews[id].reviewed, note, updated_at: new Date().toISOString() });
    setStatus(error ? 'Could not save the note.' : 'Note saved.');
  }
});
document.addEventListener('focusout', e => { if (e.target.matches?.('[data-note]') && tPending) setTimeout(renderTeacher, 0) });

// ---------- sign-back-in PIN ----------
async function checkPin() {
  if (role !== 'student' || !classes.length) { $('#pincard').hidden = true; return }
  const { data } = await sb.rpc('has_pin');
  $('#pincard').hidden = data !== false;
}
$('#pincard').onsubmit = async e => {
  e.preventDefault();
  const pin = $('#mypin').value.trim();
  if (!/^[0-9]{4}$/.test(pin)) return msg('#pinmsg', 'Your PIN must be 4 digits.', 'err');
  const { error } = await sb.rpc('set_my_pin', { p_pin: pin });
  if (error) return msg('#pinmsg', 'Could not save your PIN. Try again.', 'err');
  $('#mypin').value = ''; msg('#pinmsg', 'Saved! Sign back in anywhere with your class code, name and this PIN.', 'ok');
  setTimeout(() => { $('#pincard').hidden = true; clearMsg('#pinmsg') }, 4000);
};
const shownPins = {};
let pinStatus = {};

// ---------- start ----------
async function boot() {
  const { data } = await sb.auth.getSession();
  session = data.session; uid = session?.user?.id || null;
  role = !session ? null : session.user.is_anonymous ? 'student' : 'teacher';
  classes = []; topics = []; subs = []; reactions = []; reviews = {}; roster = []; comments = []; holds = []; classId = null;
  if (role === 'teacher') {
    const { data: ok } = await sb.rpc('claim_first_teacher');
    isTeacher = !!ok;
  }
  if (role) {
    try { await loadClasses() } catch (e) { setStatus('Could not load your classes.'); console.error(e) }
    if (classId) await loadClass();
    else setStatus(role === 'teacher' ? (isTeacher ? 'Create a class to get started' : 'Signed in') : 'Enter your class code to get started');
  } else setStatus('Welcome to VidFlip');
  render(); route();
  checkPin();
}

async function start() {
  if (/PASTE_YOUR/.test(SUPABASE_URL + SUPABASE_ANON_KEY)) { setStatus('Not connected yet'); route(); return }
  sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  let last;
  sb.auth.onAuthStateChange((ev, s) => {
    const id = s?.user?.id || null;
    if (id === last) return;
    last = id;
    if (joining) { session = s; uid = id; role = 'student'; return }
    setTimeout(boot, 0);
  });
  setInterval(() => {
    if (document.visibilityState === 'visible' && classId && !busy && !$('#dlg').open) loadClass();
  }, 20000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && classId) loadClass() });
}
start();
