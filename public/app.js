'use strict';
/* CurseBox Online — site. Todo texto vindo dos computadores/jogadores é inserido com textContent (nunca innerHTML). */
const $ = id => document.getElementById(id);
const COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const okColor = c => (typeof c === 'string' && COLOR_RE.test(c) ? c : '');

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'color') { const c = okColor(v); if (c) el.style.color = c; }
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'disabled' || k === 'value' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
const clear = el => { while (el.firstChild) el.removeChild(el.firstChild); };

// ------------------------------------------------------------------ estado
let token = sessionStorage.getItem('cb_token') || '';
let me = null, ws = null, retry = 0, retryTimer = null, wantWs = false;
let computers = [];                  // {id,name,online,lastSeen,version,static}
const states = {};                   // id -> {state, at}
const convs = new Map();             // "c|key" -> meta {c,key,...}
const msgCache = new Map();          // "c|key" -> [mensagens]
let selPc = null;                    // computador da aba Contas
let selConv = null;                  // "c|key"
let activeTab = 'chat';
let soundOn = localStorage.getItem('cb_sound') !== '0';
const pending = new Map();           // reqId -> callback
const ck = (c, key) => c + '|' + key;
const pcName = id => (computers.find(x => x.id === id) || {}).name || id;

// ------------------------------------------------------------------ util
function toast(msg, bad) {
  const t = $('toast'); t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 4000);
}
function fmtTime(ms) {
  if (!ms) return '';
  const d = new Date(ms), p = n => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function fold(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }
function beep() {
  if (!soundOn) return;
  try {
    const ctx = beep.ctx || (beep.ctx = new (window.AudioContext || window.webkitAudioContext)());
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = 880; g.gain.value = 0.08;
    o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.18);
  } catch { /* sem áudio */ }
}
async function api(method, url, body) {
  const r = await fetch(url, {
    method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && url !== '/api/login') { logout(); throw new Error(data.error || 'Sessão expirada.'); }
  if (!r.ok) throw new Error(data.error || 'Erro ' + r.status);
  return data;
}
function openModal(...nodes) {
  clear($('modalBox')); $('modalBox').append(...nodes); $('modal').classList.remove('hidden');
}
const closeModal = () => $('modal').classList.add('hidden');
$('modal').addEventListener('mousedown', e => { if (e.target === $('modal')) closeModal(); });

// ------------------------------------------------------------------ login / sessão
$('loginForm').addEventListener('submit', async e => {
  e.preventDefault(); $('lErr').textContent = '';
  try {
    const r = await api('POST', '/api/login', { user: $('lUser').value, password: $('lPass').value });
    token = r.token; sessionStorage.setItem('cb_token', token); $('lPass').value = '';
    start();
  } catch (err) { $('lErr').textContent = err.message; }
});
function logout() {
  wantWs = false; token = ''; sessionStorage.removeItem('cb_token');
  if (ws) { try { ws.close(); } catch { /* ok */ } ws = null; }
  $('appView').classList.add('hidden'); $('loginView').classList.remove('hidden');
}
$('btnLogout').addEventListener('click', logout);
$('btnSound').addEventListener('click', () => {
  soundOn = !soundOn; localStorage.setItem('cb_sound', soundOn ? '1' : '0');
  $('btnSound').textContent = soundOn ? '🔔 Som ON' : '🔕 Som OFF'; if (soundOn) beep();
});
$('btnPass').addEventListener('click', () => {
  const o = h('input', { type: 'password', placeholder: 'senha atual', autocomplete: 'current-password' });
  const n = h('input', { type: 'password', placeholder: 'nova senha (8+)', autocomplete: 'new-password' });
  const err = h('div', { class: 'err' });
  openModal(h('h3', { text: '🔑 Trocar minha senha' }), o, n, err,
    h('div', { class: 'row' },
      h('button', { class: 'btn green', text: 'Trocar', onclick: async () => {
        try { const r = await api('POST', '/api/password', { old: o.value, next: n.value }); token = r.token; sessionStorage.setItem('cb_token', token); closeModal(); toast('Senha trocada.'); reconnect(); }
        catch (e) { err.textContent = e.message; }
      } }),
      h('button', { class: 'btn', text: 'Cancelar', onclick: closeModal })));
});

async function start() {
  try { me = await api('GET', '/api/me'); } catch { return logout(); }
  $('loginView').classList.add('hidden'); $('appView').classList.remove('hidden');
  $('meText').textContent = `${me.name} (${me.role})`;
  $('btnSound').textContent = soundOn ? '🔔 Som ON' : '🔕 Som OFF';
  $('tabAdmin').classList.toggle('hidden', me.role !== 'owner');
  // quem só tem o papel "chat" não vê a aba de contas
  document.querySelector('[data-tab="accounts"]').classList.toggle('hidden', me.role === 'chat');
  wantWs = true; connectWs();
}

// ------------------------------------------------------------------ WebSocket
function setConn(on, text) { const c = $('connState'); c.className = 'conn ' + (on ? 'on' : 'off'); c.textContent = '● ' + text; }
function reconnect() { if (ws) { try { ws.close(); } catch { /* ok */ } } }
function connectWs() {
  if (!wantWs || ws) return;
  setConn(false, 'conectando…');
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  ws.onopen = () => { retry = 0; ws.send(JSON.stringify({ t: 'auth', token })); };
  ws.onmessage = ev => { let m; try { m = JSON.parse(ev.data); } catch { return; } onMsg(m); };
  ws.onclose = ev => {
    ws = null; setConn(false, 'desconectado');
    clearInterval(connectWs.ping);
    if (ev.code === 4001) { toast('Sessão encerrada. Entre de novo.', true); return logout(); }
    if (wantWs) { retry = Math.min(retry + 1, 6); clearTimeout(retryTimer); retryTimer = setTimeout(connectWs, Math.min(1000 * 2 ** retry, 15000)); }
  };
}
function send(obj) { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(obj)); return true; } return false; }

function onMsg(m) {
  switch (m.t) {
    case 'init':
      setConn(true, 'online');
      clearInterval(connectWs.ping); connectWs.ping = setInterval(() => send({ t: 'ping' }), 25000);
      computers = m.computers || [];
      convs.clear(); for (const c of m.convs || []) convs.set(ck(c.c, c.key), c);
      for (const k of Object.keys(states)) delete states[k];
      Object.assign(states, m.states || {});
      if (!selPc || !computers.some(c => c.id === selPc)) selPc = computers[0] ? computers[0].id : null;
      renderAll(); if (selConv && convs.has(selConv)) openConv(selConv, false);
      break;
    case 'computers': computers = m.list || []; if (selPc && !computers.some(c => c.id === selPc)) selPc = computers[0] ? computers[0].id : null; renderPcBar(); renderPcSelect(); renderAccounts(); if (activeTab === 'admin') loadAdmin(); break;
    case 'presence': {
      const c = computers.find(x => x.id === m.c);
      if (c) { c.online = m.online; c.lastSeen = m.lastSeen; if (m.version) c.version = m.version; }
      renderPcBar(); renderHeader(); renderAccounts(); break;
    }
    case 'state': states[m.c] = { state: m.state, at: m.at }; if (m.c === selPc) { renderHeader(); renderAccounts(); } break;
    case 'chat.convs': {
      for (const k of [...convs.keys()]) if (k.startsWith(m.c + '|')) convs.delete(k);
      for (const c of m.convs || []) convs.set(ck(m.c, c.key), { c: m.c, ...c });
      renderConvs(); updateUnread(); if (selConv && convs.has(selConv)) openConv(selConv, false); break;
    }
    case 'chat.conv': {
      const k = ck(m.c, m.conv.key), old = convs.get(k);
      convs.set(k, { c: m.c, ...m.conv });
      if (old && m.conv.unread > old.unread) beep();
      renderConvs(); updateUnread(); if (k === selConv) renderConvHead(); break;
    }
    case 'chat.msg': {
      const k = ck(m.c, m.conv), arr = msgCache.get(k);
      if (arr) { const i = arr.findIndex(x => x.id === m.msg.id); if (i >= 0) arr[i] = m.msg; else arr.push(m.msg); arr.sort((a, b) => a.time - b.time); }
      if (k === selConv) renderMsgs(); break;
    }
    case 'chat.status': {
      const k = ck(m.c, m.conv), arr = msgCache.get(k), msg = arr && arr.find(x => x.id === m.id);
      if (msg) { msg.status = m.status; if (k === selConv) renderMsgs(); } break;
    }
    case 'chat.full': {
      const k = ck(m.c, m.conv.key); msgCache.set(k, m.conv.msgs || []);
      if (k === selConv) renderMsgs(); break;
    }
    case 'cmd.result': {
      const cb = pending.get(m.reqId); if (cb) { pending.delete(m.reqId); cb(m); } break;
    }
    default: break;
  }
}

// ------------------------------------------------------------------ abas
document.querySelectorAll('.tab').forEach(btn => btn.addEventListener('click', () => {
  activeTab = btn.dataset.tab;
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b === btn));
  for (const t of ['chat', 'accounts', 'admin']) $('tab-' + t).classList.toggle('hidden', t !== activeTab);
  if (activeTab === 'admin') loadAdmin();
}));

function renderAll() { renderPcBar(); renderPcSelect(); renderHeader(); renderConvs(); renderAccounts(); updateUnread(); }

// ------------------------------------------------------------------ barra de computadores
function renderPcBar() {
  const bar = $('pcBar'); clear(bar);
  if (!computers.length) { bar.append(h('span', { class: 'muted', text: 'Nenhum computador liberado para você.' })); return; }
  for (const c of computers) {
    bar.append(h('div', { class: 'pc' + (c.id === selPc ? ' sel' : ''), title: c.online ? 'Online' : 'Offline desde ' + fmtTime(c.lastSeen), onclick: () => { selPc = c.id; renderPcBar(); renderHeader(); renderAccounts(); } },
      h('span', { class: 'dot' + (c.online ? ' on' : '') }), h('span', { text: c.name }),
      c.version ? h('span', { class: 'muted small', text: 'v' + c.version }) : null));
  }
}
function renderPcSelect() {
  const s = $('convPc'), cur = s.value; clear(s);
  s.append(h('option', { value: '', text: 'Todos os computadores' }));
  for (const c of computers) s.append(h('option', { value: c.id, text: c.name }));
  s.value = computers.some(c => c.id === cur) ? cur : '';
}
$('convPc').addEventListener('change', renderConvs);
$('convSearch').addEventListener('input', renderConvs);

// ------------------------------------------------------------------ cabeçalho
function renderHeader() {
  const st = selPc && states[selPc] ? states[selPc].state : null, comp = computers.find(c => c.id === selPc);
  const gs = $('globalStatus'); clear(gs);
  if (!comp) { gs.append(h('span', { class: 'muted', text: 'Escolha um computador.' })); }
  else if (!comp.online) gs.append(h('span', { class: 'muted', text: `${comp.name} está OFFLINE (visto ${fmtTime(comp.lastSeen) || 'nunca'}).` }));
  else if (st && st.header) {
    const hd = st.header;
    gs.append(h('span', { color: hd.statusColor, text: (hd.busy && hd.busy.on ? '⏳ ' + hd.busy.text + ' — ' : '') + (hd.status || '') }));
  } else gs.append(h('span', { class: 'muted', text: 'Aguardando dados do CurseBox…' }));
  $('cntAccounts').textContent = '👤 ' + (st && st.header ? st.header.accounts : 0) + ' contas';
  $('cntOpen').textContent = '🎮 ' + (st && st.header ? st.header.open : 0) + ' abertos';
  $('verText').textContent = st && st.v ? 'v' + st.v + ' · Online' : 'Online';
}

// ------------------------------------------------------------------ CHAT GLOBAL
function sortedConvs() {
  const q = fold($('convSearch').value.trim()), pc = $('convPc').value;
  return [...convs.values()].filter(c => (!pc || c.c === pc) && (!q || fold(c.peerFull).includes(q) || fold(c.peer).includes(q) || fold(c.character).includes(q)))
    .sort((a, b) => b.lastTime - a.lastTime);
}
function renderConvs() {
  const box = $('convItems'); clear(box);
  const list = sortedConvs();
  if (!list.length) box.append(h('div', { class: 'muted', text: convs.size ? 'Nada encontrado.' : 'Sem conversas ainda.' }));
  for (const c of list.slice(0, 400)) {
    const k = ck(c.c, c.key);
    box.append(h('div', { class: 'conv' + (k === selConv ? ' sel' : '') + (c.unread ? ' unread' : ''), onclick: () => openConv(k, true) },
      h('div', { class: 'l1' }, h('span', { text: c.peerFull || c.peer || '(sistema)' }),
        c.faction ? h('span', { class: c.faction === 'Horda' ? 'fh' : 'fa', text: '· ' + c.faction }) : null,
        c.unread ? h('span', { class: 'unreaddot', text: String(c.unread) }) : null),
      h('div', { class: 'l2' }, h('span', { class: 'tag', text: pcName(c.c) }), h('span', { text: 'via ' + c.character }), h('span', { text: fmtTime(c.lastTime) })),
      h('div', { class: 'prev', text: c.lastPreview })));
  }
}
function updateUnread() {
  let n = 0; for (const c of convs.values()) n += c.unread || 0;
  const b = $('chatBadge'); b.textContent = String(n); b.classList.toggle('hidden', n === 0);
  document.title = (n ? `(${n}) ` : '') + 'CurseBox Online';
}
function openConv(k, byClick) {
  selConv = k; const c = convs.get(k); if (!c) return;
  renderConvs(); renderConvHead(); $('sendForm').classList.remove('hidden'); $('sendInfo').textContent = '';
  if (!msgCache.has(k)) msgCache.set(k, []);
  renderMsgs();
  send({ t: 'chat.open', c: c.c, conv: c.key });
  if (byClick && c.unread) send({ t: 'cmd', c: c.c, name: 'chat.markread', args: { conv: c.key }, reqId: 'r' + Date.now() });
}
function renderConvHead() {
  const hd = $('convHead'); clear(hd); const c = convs.get(selConv);
  if (!c) { hd.append(h('span', { class: 'muted', text: 'Escolha uma conversa à esquerda.' })); return; }
  hd.append(h('span', { text: c.peerFull || c.peer }), c.faction ? h('span', { class: c.faction === 'Horda' ? 'fh' : 'fa', text: '· ' + c.faction }) : null,
    h('span', { class: 'tag', text: pcName(c.c) }), h('span', { class: 'muted small', text: 'via ' + c.character }));
}
function renderMsgs() {
  const box = $('msgs'); clear(box);
  const arr = msgCache.get(selConv) || [];
  for (const m of arr) {
    const kind = String(m.kind || '').toLowerCase();
    const cls = kind === 'outgoing' ? 'out' : kind === 'incoming' ? 'in' + (m.gm ? ' gm' : '') : kind === 'failed' ? 'failed' : kind === 'who' ? 'who' + (String(m.text).includes('ONLINE') ? ' online' : '') : 'system';
    box.append(h('div', { class: 'bubble ' + cls }, h('div', { text: (m.gm && kind === 'incoming' ? '[GM] ' : '') + m.text }),
      h('div', { class: 'meta', text: fmtTime(m.time) + (m.status ? '  ' + m.status : '') })));
  }
  box.scrollTop = box.scrollHeight;
}
$('sendForm').addEventListener('submit', e => {
  e.preventDefault();
  const c = convs.get(selConv), text = $('sendText').value.trim();
  if (!c || !text) return;
  const reqId = 'q' + Date.now() + Math.random().toString(36).slice(2, 6);
  if (!send({ t: 'cmd', c: c.c, name: 'chat.send', args: { conv: c.key, text }, reqId })) return toast('Sem conexão com o servidor.', true);
  $('sendBtn').disabled = true; $('sendInfo').textContent = 'Enviando para o computador…';
  pending.set(reqId, r => {
    $('sendBtn').disabled = false;
    if (r.ok) { $('sendText').value = ''; $('sendInfo').textContent = 'Enviado ao CurseBox (o status aparece na mensagem).'; }
    else { $('sendInfo').textContent = '✖ ' + (r.error || 'falhou'); toast(r.error || 'Falhou', true); }
  });
  setTimeout(() => { if (pending.delete(reqId)) { $('sendBtn').disabled = false; $('sendInfo').textContent = '✖ sem resposta do servidor'; } }, 70000);
});

// ------------------------------------------------------------------ CONTAS E MACROS
const ROLE_RANK = { chat: 1, operator: 2, owner: 3 };

// Manda um comando ao CurseBox do computador selecionado e mostra o resultado.
function runCmd(name, args, btn, confirmMsg) {
  const comp = computers.find(c => c.id === selPc);
  if (!comp || !comp.online) return toast('Este computador está offline.', true);
  if (confirmMsg && !confirm(comp.name + ': ' + confirmMsg)) return;
  const reqId = 'c' + Date.now() + Math.random().toString(36).slice(2, 6);
  if (!send({ t: 'cmd', c: comp.id, name, args: args || {}, reqId })) return toast('Sem conexão com o servidor.', true);
  if (btn) btn.disabled = true;
  const done = r => { if (btn) btn.disabled = false; if (r.ok) toast('✔ Enviado a ' + comp.name + '.'); else toast(r.error || 'Falhou.', true); renderAccounts(); };
  pending.set(reqId, done);
  setTimeout(() => { if (pending.delete(reqId)) { if (btn) btn.disabled = false; toast('Sem resposta do computador.', true); } }, 70000);
}

// Liga/desliga os botões da barra conforme o estado do computador selecionado.
function updateToolbar(comp, st) {
  const online = !!(comp && comp.online && st && st.header), operator = !!(me && ROLE_RANK[me.role] >= 2);
  const busy = online && st.header.busy && st.header.busy.on, hd = online ? st.header : {};
  for (const b of document.querySelectorAll('#toolbar button[data-cmd]')) {
    let on = online && operator;
    if (b.dataset.busy) on = on && busy && (b.dataset.cmd !== 'login.stop' || hd.busy.cancel) && (b.dataset.cmd !== 'login.pause' || hd.busy.pause);
    else if (b.dataset.heavy) on = on && !busy;
    if (b.dataset.cmd === 'macro.cyclestop') on = on && !!hd.cycle;
    b.disabled = !on;
  }
  $('btnPause').textContent = hd.pauseText || '⏸ Pausar';
  $('btnCycle').textContent = hd.cycle ? '⏹ Ciclo: parar' : 'Ciclo';
  const ins = [$('macMin'), $('macMax')];
  for (const el of ins) {
    el.disabled = !(online && operator);
    if (online && document.activeElement !== el && !el.dataset.touched && hd.gmin) el.value = el.id === 'macMin' ? hd.gmin : hd.gmax;
  }
  $('btnMacApply').disabled = !(online && operator);
  $('toolNote').textContent = !comp ? '' : !comp.online ? '🔌 Computador offline: os botões voltam quando o CurseBox reconectar.'
    : !operator ? '👁 Seu papel só permite ver.' : busy ? '⏳ O CurseBox está ocupado (' + (hd.busy.text || 'tarefa em andamento') + '). Só Pausar/Parar ficam ativos.' : '';
}
for (const el of [$('macMin'), $('macMax')]) el.addEventListener('input', () => { el.dataset.touched = '1'; });
$('toolbar').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || b.disabled) return;
  if (b.id === 'btnMacApply') {
    const min = parseInt($('macMin').value, 10), max = parseInt($('macMax').value, 10);
    if (!(min >= 1) || !(max > min)) return toast('Informe mínimo (1 ou mais) e máximo maior que o mínimo.', true);
    delete $('macMin').dataset.touched; delete $('macMax').dataset.touched;
    return runCmd('macro.apply', { min, max }, b, 'Aplicar mínimo ' + min + ' s e máximo ' + max + ' s a TODAS as contas?');
  }
  if (b.dataset.cmd) runCmd(b.dataset.cmd, {}, b, b.dataset.confirm);
});

function renderAccounts() {
  const list = $('accList'), realms = $('realms'); clear(list); clear(realms);
  const comp = computers.find(c => c.id === selPc), st = selPc && states[selPc] ? states[selPc].state : null;
  $('macroMin').textContent = st && st.header ? st.header.macroMin || '' : '';
  $('btnEnterAll').textContent = '👤 Logar todas (' + (st && st.accounts ? st.accounts.filter(a => a.charSelect).length : 0) + ')';
  updateToolbar(comp, st);
  $('macroCount').replaceChildren();
  if (!comp) return;
  if (!st) { list.append(h('div', { class: 'muted', text: comp.online ? 'Aguardando dados do CurseBox…' : 'Computador offline.' })); return; }
  if (!comp.online) list.append(h('div', { class: 'muted', text: 'OFFLINE — mostrando a última leitura de ' + fmtTime(states[selPc].at) + '.' }));

  for (const [label, arr, cls] of [['Horda', st.realms && st.realms.horde, '#c41e3a'], ['Aliança', st.realms && st.realms.alliance, '#3fa7ff']]) {
    const row = h('div', { class: 'realmrow' }, h('span', { color: cls, text: '● ' + label }));
    for (const r of arr || []) row.append(h('span', { class: 'realmchip', title: r.tip || '', text: `${r.realm} ${r.count}` }));
    realms.append(row);
  }
  if (st.realms && st.realms.info) realms.append(h('span', { class: 'muted small', text: st.realms.info }));
  $('macroCount').append(h('span', { text: '🤖 ' }), h('span', { class: 'on-c', text: 'ON ' + (st.header.macroOn || 0) }), h('span', { text: '  |  ' }), h('span', { class: 'off-c', text: 'OFF ' + (st.header.macroOff || 0) }),
    st.header.cycle ? h('span', { class: 'muted', text: '   ·   Ciclo: ' + st.header.cycle }) : null);

  const canAct = !!(comp.online && me && ROLE_RANK[me.role] >= 2);
  for (const a of st.accounts || []) {
    const b = a.bridge || {};
    const fText = a.charSelect ? 'Logar o personagem?' : a.loginScreen ? 'Iniciar login automático?' : a.notif ? '💬 ABRIR!' : '🔍 Foco';
    const fCls = a.charSelect ? 'sel' : a.loginScreen ? 'loginscr' : a.notif ? 'notif' : '';
    const rob = !a.macroOn ? 'off' : a.macroRunning ? 'run' : 'wait';
    list.append(h('div', { class: 'acc' + (a.notif ? ' notif' : '') },
      h('div', { class: 'focusbtn ' + fCls + (canAct && (a.charSelect || a.loginScreen || a.notif) ? ' clickable' : ''), text: fText,
        onclick: canAct && (a.charSelect || a.loginScreen || a.notif) ? () => runCmd('acc.act', { login: a.login }, null) : null }),
      h('div', { class: 'accLogin', title: a.login, text: a.login }),
      h('div', { class: 'num', text: String(a.min) }), h('div', { class: 'num', text: String(a.max) }),
      h('div', { class: 'robot ' + rob + (canAct && a.open ? ' clickable' : ''), title: (a.macroInfo || '') + (canAct && a.open ? '\nClique para ligar/desligar a macro desta conta.' : ''), text: '🤖',
        onclick: canAct && a.open ? () => runCmd('acc.macro', { login: a.login }, null) : null }),
      h('div', { class: 'bridge' },
        h('span', { title: b.signal || '', color: b.signalColor, text: '📡' }),
        h('span', { text: b.character || '' }), h('span', { color: b.factionColor, text: b.faction || '' }),
        h('span', { color: b.subColor, text: '💳 ' + (b.sub || '—') }), h('span', { color: b.silenceColor, text: '🔇 ' + (b.silence || '—') })),
      h('div', { class: 'stat', color: a.statusColor, title: a.status, text: (a.open ? '' : '○ ') + a.status })));
  }
}

// ------------------------------------------------------------------ ADMINISTRAÇÃO
async function loadAdmin() {
  try {
    const r = await api('GET', '/api/admin/users');
    renderAdminUsers(r.users, r.computers); renderAdminComputers();
  } catch (e) { toast(e.message, true); }
}
function showToken(title, r) {
  const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  openModal(h('h3', { text: title }),
    h('div', { class: 'muted', text: 'Cole estes dois dados no CurseBox (botão 🌐 Online). O token só aparece AGORA; guarde-o.' }),
    h('div', { class: 'muted small', text: 'Endereço do servidor' }), h('code', { text: url }),
    h('div', { class: 'muted small', text: 'Token do computador "' + r.name + '"' }), h('code', { text: r.token }),
    h('div', { class: 'row' }, h('button', { class: 'btn', text: 'Fechar', onclick: closeModal })));
}
function renderAdminComputers() {
  const box = $('pcTable'); clear(box);
  const t = h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Nome' }), h('th', { text: 'ID' }), h('th', { text: 'Estado' }), h('th', { text: 'Versão' }), h('th', { text: '' }))));
  const tb = h('tbody');
  for (const c of computers) {
    tb.append(h('tr', {}, h('td', { text: c.name + (c.static ? ' (fixo)' : '') }), h('td', { class: 'muted', text: c.id }),
      h('td', {}, h('span', { class: 'dot' + (c.online ? ' on' : '') }), ' ', c.online ? 'online' : 'offline'), h('td', { class: 'muted', text: c.version || '' }),
      h('td', {}, c.static ? null : h('button', { class: 'btn small blue', text: 'Novo token', onclick: async () => {
        if (!confirm('Gerar novo token? O CurseBox deste computador será desconectado até você colar o novo.')) return;
        try { showToken('🔑 Novo token', await api('POST', `/api/admin/computers/${c.id}/rotate`)); } catch (e) { toast(e.message, true); }
      } }), c.static ? null : h('button', { class: 'btn small red', text: 'Apagar', onclick: async () => {
        if (!confirm(`Apagar "${c.name}" e o histórico de chat dele neste servidor?`)) return;
        try { await api('DELETE', `/api/admin/computers/${c.id}`); toast('Computador apagado.'); loadAdmin(); } catch (e) { toast(e.message, true); }
      } }))));
  }
  t.append(tb); box.append(t);
}
function renderAdminUsers(users, allPcs) {
  const box = $('userTable'); clear(box);
  const t = h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Usuário' }), h('th', { text: 'Papel' }), h('th', { text: 'Computadores' }), h('th', { text: 'Ativo' }), h('th', { text: '' }))));
  const tb = h('tbody');
  for (const u of users) {
    const role = h('select', { onchange: () => save({ role: role.value }) },
      ...['chat', 'operator', 'owner'].map(r => h('option', { value: r, text: r, selected: r === u.role })));
    const all = u.role === 'owner' || (u.computers || []).includes('*');
    const checks = h('div', { class: 'checks' });
    if (u.role === 'owner') checks.append(h('span', { class: 'muted', text: 'todos' }));
    else {
      checks.append(h('label', {}, h('input', { type: 'checkbox', checked: all, onchange: e => save({ computers: e.target.checked ? ['*'] : [] }) }), 'todos'));
      if (!all) for (const c of allPcs) checks.append(h('label', {}, h('input', { type: 'checkbox', checked: (u.computers || []).includes(c.id), onchange: () => {
        const ids = [...checks.querySelectorAll('input[data-id]')].filter(i => i.checked).map(i => i.dataset.id); save({ computers: ids });
      }, 'data-id': c.id }), c.name));
    }
    async function save(patch) { try { await api('PUT', '/api/admin/users/' + encodeURIComponent(u.name), patch); toast('Salvo.'); loadAdmin(); } catch (e) { toast(e.message, true); loadAdmin(); } }
    tb.append(h('tr', {}, h('td', { text: u.name }), h('td', {}, role), h('td', {}, checks),
      h('td', {}, h('input', { type: 'checkbox', checked: !u.disabled, onchange: e => save({ disabled: !e.target.checked }) })),
      h('td', {}, h('button', { class: 'btn small blue', text: 'Nova senha', onclick: () => { const p = prompt('Nova senha para ' + u.name + ' (8+ caracteres):'); if (p) save({ password: p }); } }),
        h('button', { class: 'btn small red', text: 'Apagar', onclick: async () => {
          if (!confirm('Apagar o usuário ' + u.name + '?')) return;
          try { await api('DELETE', '/api/admin/users/' + encodeURIComponent(u.name)); toast('Apagado.'); loadAdmin(); } catch (e) { toast(e.message, true); }
        } }))));
  }
  t.append(tb); box.append(t);
}
$('pcAdd').addEventListener('click', async () => {
  const name = $('pcNewName').value.trim(); if (!name) return;
  try { const r = await api('POST', '/api/admin/computers', { name }); $('pcNewName').value = ''; showToken('💻 Computador criado', r); loadAdmin(); }
  catch (e) { toast(e.message, true); }
});
$('uAdd').addEventListener('click', async () => {
  try {
    await api('POST', '/api/admin/users', { name: $('uName').value.trim(), password: $('uPass').value, role: $('uRole').value, computers: [] });
    $('uName').value = ''; $('uPass').value = ''; toast('Usuário criado. Marque os computadores dele na tabela.'); loadAdmin();
  } catch (e) { toast(e.message, true); }
});

// ------------------------------------------------------------------ início
if (token) start(); else $('loginView').classList.remove('hidden');
