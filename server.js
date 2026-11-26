'use strict';
/*
 * CurseBox Online — servidor (Node.js 18+, SEM dependências externas)
 *
 *  - Site (pasta public/) + API de login/administração + WebSocket (/ws)
 *  - Cada CurseBox (agente) conecta DE SAÍDA com um token de computador. Nada entra no PC.
 *  - Navegadores conectam com o token de sessão (login do site).
 *  - O servidor só repassa o que está na lista branca (COMMANDS). Nunca há acesso ao PC.
 *
 * Variáveis de ambiente:
 *   PORT             porta (padrão 3000)
 *   DATA_DIR         pasta de dados (padrão ./data). Em hospedagem gratuita ela é apagada a cada reinício.
 *   OWNER_USER       usuário dono (recomendado). Se OWNER_PASS também existir, a senha do dono é SEMPRE esta.
 *   OWNER_PASS       senha do dono (mín. 8 caracteres)
 *   SESSION_SECRET   segredo das sessões (se vazio, é gerado e guardado em DATA_DIR)
 *   COMPUTERS        computadores fixos que sobrevivem a reinícios: "Casa=segredo1,Trabalho=segredo2"
 *                    (segredo com 16+ caracteres; o token do agente fica "<id>.<segredo>", veja o painel)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

const PORT = parseInt(process.env.PORT || '3000', 10);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_MS = 12 * 3600 * 1000;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_AGENT_PAYLOAD = 4 * 1024 * 1024;
const MAX_BROWSER_PAYLOAD = 700 * 1024;   // folga para o envio de prints/.wav (até 300 KB, em base64)
const MAX_MSGS_PER_CONV = 200;
const MAX_CONVS_PER_PC = 2000;
const ROLE_RANK = { chat: 1, operator: 2, owner: 3 };

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------------------------------------------------------------- utilidades
const log = (...a) => console.log(new Date().toISOString(), ...a);
const safeEq = (a, b) => {
  const A = Buffer.from(String(a)), B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
};
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const clip = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8')); } catch { return fallback; }
}
function writeJson(file, obj) {   // gravação atômica
  const p = path.join(DATA_DIR, file), tmp = p + '.tmp';
  try { fs.writeFileSync(tmp, JSON.stringify(obj)); fs.renameSync(tmp, p); } catch (e) { log('erro ao gravar', file, e.message); }
}

let SECRET = process.env.SESSION_SECRET || '';
if (!SECRET) {
  const f = path.join(DATA_DIR, 'secret.key');
  try { SECRET = fs.readFileSync(f, 'utf8').trim(); } catch { /* cria abaixo */ }
  if (!SECRET) { SECRET = crypto.randomBytes(32).toString('hex'); try { fs.writeFileSync(f, SECRET, { mode: 0o600 }); } catch { /* ok */ } }
}

function signToken(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
}
function verifyToken(tok) {
  if (typeof tok !== 'string' || tok.length > 2000) return null;
  const i = tok.indexOf('.');
  if (i < 1) return null;
  const body = tok.slice(0, i), sig = tok.slice(i + 1);
  const exp = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (!safeEq(sig, exp)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return p && p.exp > Date.now() ? p : null;
  } catch { return null; }
}

async function hashPassword(pw, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const h = await scrypt(pw, salt, 64);
  return { salt, hash: h.toString('hex') };
}
async function checkPassword(pw, user) {
  const h = await scrypt(String(pw), user.salt, 64);
  return safeEq(h.toString('hex'), user.hash);
}

// ---------------------------------------------------------------- usuários e computadores
let users = readJson('users.json', {});            // nome -> {salt,hash,role,computers,disabled,tv,created}
let computers = readJson('computers.json', {});    // id -> {name,secretHash,created,static?}

const saveUsers = () => writeJson('users.json', users);
const saveComputers = () => writeJson('computers.json', Object.fromEntries(Object.entries(computers).filter(([, c]) => !c.static)));

async function bootstrap() {
  const ou = process.env.OWNER_USER, op = process.env.OWNER_PASS;
  if (ou && op) {
    if (op.length < 8) throw new Error('OWNER_PASS precisa ter pelo menos 8 caracteres');
    const { salt, hash } = await hashPassword(op);
    const prev = users[ou];
    users[ou] = { salt, hash, role: 'owner', computers: ['*'], disabled: false, tv: prev ? prev.tv : 1, created: prev ? prev.created : Date.now() };
    saveUsers();
  } else if (!Object.values(users).some(u => u.role === 'owner')) {
    const pw = crypto.randomBytes(9).toString('base64url');
    const { salt, hash } = await hashPassword(pw);
    users.dono = { salt, hash, role: 'owner', computers: ['*'], disabled: false, tv: 1, created: Date.now() };
    saveUsers();
    log('==================================================================');
    log(' PRIMEIRO ACESSO — usuário: dono   senha: ' + pw);
    log(' (anote e troque em "Administração". Defina OWNER_USER/OWNER_PASS para fixar.)');
    log('==================================================================');
  }
  // computadores fixos por variável de ambiente
  for (const part of String(process.env.COMPUTERS || '').split(',').map(s => s.trim()).filter(Boolean)) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const name = part.slice(0, i).trim(), secret = part.slice(i + 1).trim();
    if (secret.length < 16) { log('COMPUTERS: segredo de "' + name + '" tem menos de 16 caracteres; ignorado'); continue; }
    const id = 's' + sha256(name).slice(0, 7);
    computers[id] = { name, secretHash: sha256(secret), created: Date.now(), static: true };
  }
}

// ---------------------------------------------------------------- estado em memória
const agents = new Map();        // id -> { ws, version, pcName, since }
const stateCache = new Map();    // id -> { state, at }
const lastSeen = new Map();      // id -> ms
const browsers = new Set();      // { ws, name, role, exp }
const chat = new Map();          // id -> Map(convKey -> conv{...meta, msgs:[]})
let chatDirty = false;

(function loadChat() {
  const d = readJson('chat.json', {});
  for (const [id, convs] of Object.entries(d)) {
    const m = new Map();
    for (const c of convs) m.set(c.key, c);
    chat.set(id, m);
  }
})();
setInterval(() => {
  if (!chatDirty) return;
  chatDirty = false;
  const out = {};
  for (const [id, m] of chat) out[id] = [...m.values()];
  writeJson('chat.json', out);
}, 30000).unref();

const audit = (user, action, extra) => {
  const line = JSON.stringify({ at: new Date().toISOString(), user, action, ...extra });
  try { fs.appendFileSync(path.join(DATA_DIR, 'audit.log'), line + '\n'); } catch { /* ok */ }
};

function canSee(u, id) { return u.role === 'owner' || (u.computers || []).includes('*') || (u.computers || []).includes(id); }
function computerList(u) {
  return Object.entries(computers).filter(([id]) => canSee(u, id)).map(([id, c]) => ({
    id, name: c.name, online: agents.has(id), lastSeen: lastSeen.get(id) || 0,
    version: agents.get(id)?.version || '', static: !!c.static,
  }));
}

// lista branca de comandos que um navegador pode mandar a um agente
// Cada comando tem o papel mínimo e um validador de argumentos (devolve os args limpos ou uma string de erro).
// Nunca passa adiante nada além do que o validador devolve. O agente (CurseBox) confere de novo do lado dele.
const noArgs = () => ({});
const argLogin = a => { const login = clip(a && a.login, 64).trim(); return login ? { login } : 'Conta inválida.'; };
const argInterval = a => {
  const min = Number(a && a.min), max = Number(a && a.max);
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max > 3600 || max <= min) return 'Intervalo inválido (mínimo 1, máximo maior que o mínimo e até 3600 s).';
  return { min, max };
};
const COMMANDS = {
  'chat.send': { role: 'chat', args: a => {
    const conv = clip(a && a.conv, 160), text = clip(a && a.text, 500).trim();
    return conv && text ? { conv, text } : 'Mensagem vazia.';
  } },
  'chat.markread': { role: 'chat', args: a => { const conv = clip(a && a.conv, 160); return conv ? { conv } : 'Conversa inválida.'; } },
  'chat.buyer':    { role: 'chat', args: a => { const conv = clip(a && a.conv, 160); return conv ? { conv } : 'Conversa inválida.'; } },   // 👤 Buyer status (/who)
  'chat.readall':  { role: 'chat', args: noArgs },                                                                                       // 🔄 Ler todas agora
  'chat.focus':    { role: 'operator', args: a => { const conv = clip(a && a.conv, 160); return conv ? { conv } : 'Conversa inválida.'; } },// 🔍 Focar janela (no PC)
  'chat.focusmode':{ role: 'operator', args: a => ({ on: !!(a && a.on === true) }) },                                                    // "Enviar trazendo a janela para frente"
  // Etapa 2: comandos das contas (só operator ou dono). Nada que abra janela de confirmação no PC.
  'login.all':      { role: 'operator', args: noArgs },     // ▶ Logar contas
  'login.enterall': { role: 'operator', args: noArgs },     // 👤 Logar todas
  'login.pause':    { role: 'operator', args: noArgs },     // ⏸ Pausar / ▶ Retomar
  'login.stop':     { role: 'operator', args: noArgs },     // ⏹ Parar a tarefa em andamento
  'clients.open':   { role: 'operator', args: noArgs },     // 🚀 Abrir clients
  'clients.reload': { role: 'operator', args: noArgs },     // Reload
  'clients.sync':   { role: 'operator', args: noArgs },     // 🔄 Sincronizar
  'macro.on':       { role: 'operator', args: noArgs },     // ▶ Ligar todas
  'macro.off':      { role: 'operator', args: noArgs },     // ⏹ Desligar todas
  'macro.apply':    { role: 'operator', args: argInterval },// Aplicar mínimo/máximo
  'macro.cyclestop':{ role: 'operator', args: noArgs },     // parar o ciclo (iniciar só no CurseBox: pede os tempos)
  'notif.clear':    { role: 'operator', args: noArgs },     // 🧹 Limpar notificações
  'acc.macro':      { role: 'operator', args: argLogin },   // 🤖 liga/desliga a macro de uma conta
  'acc.act':        { role: 'operator', args: argLogin },   // botão da conta (Logar personagem / login / limpar aviso)
  'acc.login':      { role: 'operator', args: argLogin },   // ▶ da linha: login só desta conta
  'acc.up':         { role: 'operator', args: argLogin },   // ▲ sobe a conta na lista
  'acc.down':       { role: 'operator', args: argLogin },   // ▼ desce a conta na lista
  'acc.close':      { role: 'operator', args: argLogin },   // ✖ fecha o client desta conta
  'acc.interval':   { role: 'operator', args: a => { const l = argLogin(a); if (typeof l === 'string') return l; const i = argInterval(a); return typeof i === 'string' ? i : { ...l, ...i }; } }, // mín/máx da macro desta conta
  // Etapa 3 (1.5.0): todos os botões do programa
  'clients.closeall':{ role: 'operator', args: noArgs },    // ✖ Fechar todos os clients (a confirmação é feita no site)
  'macro.cyclestart':{ role: 'operator', args: a => {       // ⏱ Ciclo: iniciar (4 fases, em segundos)
    const v = ['s1', 's2', 's3', 's4'].map(k => Number(a && a[k]));
    if (v.some(n => !Number.isInteger(n) || n < 1 || n > 604800)) return 'Tempo de fase inválido (1 segundo até 7 dias).';
    return { s1: v[0], s2: v[1], s3: v[2], s4: v[3] };
  } },
  'app.flash':      { role: 'operator', args: noArgs },     // 🔔 Piscar ON/OFF
  'app.testsound':  { role: 'operator', args: noArgs },     // 🔊 Testar som
  'app.sound':      { role: 'operator', args: a => { const name = clip(a && a.name, 60); return name ? { name } : 'Som inválido.'; } },
  'app.volume':     { role: 'operator', args: a => { const value = Number(a && a.value); return Number.isInteger(value) && value >= 0 && value <= 100 ? { value } : 'Volume inválido (0 a 100).'; } },
  // Só o dono: mexem em contas/senhas, no programa ou nos arquivos do CurseBox
  'acc.add':        { role: 'owner', args: a => {            // Nova conta (a senha passa pelo servidor só para chegar ao PC; nunca é guardada nem registrada)
    const login = clip(a && a.login, 64).trim();
    const password = a && typeof a.password === 'string' ? a.password : '';
    if (!login) return 'Informe o login.';
    if (!password || password.length > 128) return 'Informe a senha (até 128 caracteres).';
    return { login, password };
  } },
  'acc.remove':     { role: 'owner', args: argLogin },       // 🗑 Excluir a conta
  'acc.clear':      { role: 'owner', args: noArgs },         // 🗑 Excluir todas as contas
  'app.update':     { role: 'owner', args: noArgs },         // ⬆ Atualizar o CurseBox
  'app.wowexe':     { role: 'owner', args: a => { const p = clip(a && a.path, 260).trim(); return p ? { path: p } : 'Informe o caminho do Wow.exe.'; } },
  'app.errremove':  { role: 'owner', args: a => {
    const index = Number(a && a.index), kind = a && a.kind;
    return (kind === 'normal' || kind === 'crit') && Number.isInteger(index) && index >= 0 && index < 1000 ? { kind, index } : 'Item inválido.';
  } },
  'app.upload':     { role: 'owner', args: a => {           // envia um print/.wav para a pasta do CurseBox (nunca lê arquivos do PC)
    const kind = a && a.kind, data = a && a.data;
    if (!['preLogin', 'char', 'inGame', 'syncOn', 'syncOff', 'syncChar', 'errNormal', 'errCrit', 'wav'].includes(kind)) return 'Destino inválido.';
    if (typeof data !== 'string' || data.length < 24 || data.length > 420000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return 'Arquivo inválido ou grande demais (máximo 300 KB).';
    return { kind, data };
  } },
};

// ---------------------------------------------------------------- sanitização do que vem dos agentes
function cleanMsg(m) {
  if (!m || typeof m !== 'object') return null;
  const id = clip(m.id, 40);
  if (!id) return null;
  return {
    id, time: Number.isFinite(m.time) ? Math.floor(m.time) : Date.now(),
    kind: clip(m.kind, 16), text: clip(m.text, 2000), gm: !!m.gm, status: clip(m.status, 60),
  };
}
function cleanConvMeta(c) {
  if (!c || typeof c !== 'object') return null;
  const key = clip(c.key, 160);
  if (!key) return null;
  return {
    key, character: clip(c.character, 80), peer: clip(c.peer, 80), peerFull: clip(c.peerFull, 100),
    faction: clip(c.faction, 12), unread: Math.max(0, Math.min(9999, parseInt(c.unread, 10) || 0)),
    lastTime: Number.isFinite(c.lastTime) ? Math.floor(c.lastTime) : 0, lastPreview: clip(c.lastPreview, 200), hasGM: !!c.hasGM,
  };
}
function metaOf(conv) { const { msgs, ...meta } = conv; return meta; }
function pcChat(id) { if (!chat.has(id)) chat.set(id, new Map()); return chat.get(id); }
function trimConvs(map) {
  if (map.size <= MAX_CONVS_PER_PC) return;
  const old = [...map.values()].sort((a, b) => a.lastTime - b.lastTime).slice(0, map.size - MAX_CONVS_PER_PC);
  for (const c of old) map.delete(c.key);
}
function addMsg(conv, msg) {
  const existing = conv.msgs.find(x => x.id === msg.id);
  if (existing) { Object.assign(existing, msg); return false; }
  conv.msgs.push(msg);
  conv.msgs.sort((a, b) => a.time - b.time);
  if (conv.msgs.length > MAX_MSGS_PER_CONV) conv.msgs.splice(0, conv.msgs.length - MAX_MSGS_PER_CONV);
  return true;
}

// ---------------------------------------------------------------- envio para navegadores
function sendTo(set, filter, obj) {
  const data = JSON.stringify(obj);
  for (const b of set) if (b.authed && filter(b)) b.ws.send(data);
}
const toBrowsers = (id, minRole, obj) =>
  sendTo(browsers, b => canSee(b, id) && ROLE_RANK[b.role] >= ROLE_RANK[minRole], obj);
function broadcastComputers() {
  for (const b of browsers) if (b.authed) b.ws.send(JSON.stringify({ t: 'computers', list: computerList(b) }));
}

// ---------------------------------------------------------------- WebSocket (RFC 6455, mínimo)
class WS {
  constructor(socket, maxPayload) {
    this.socket = socket; this.maxPayload = maxPayload; this.buf = Buffer.alloc(0);
    this.frag = null; this.alive = true; this.closed = false; this.lastPong = Date.now();
    this.onmessage = null; this.onclose = null;
    socket.on('data', d => this._data(d));
    socket.on('close', () => this._closed());
    socket.on('error', () => this._closed());
    socket.setNoDelay(true);
  }
  _closed() { if (this.closed) return; this.closed = true; if (this.onclose) this.onclose(); }
  _fail(code) { this.close(code); }
  _data(d) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0, op = b[0] & 0x0f, masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f, off = 2;
      if (!masked || (b[0] & 0x70)) return this._fail(1002);
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) {
        if (b.length < 10) return;
        const big = b.readBigUInt64BE(2);
        if (big > BigInt(this.maxPayload)) return this._fail(1009);
        len = Number(big); off = 10;
      }
      if (len > this.maxPayload) return this._fail(1009);
      if (b.length < off + 4 + len) return;
      const mask = b.subarray(off, off + 4);
      const payload = Buffer.from(b.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buf = b.subarray(off + 4 + len);

      if (op >= 8) {                          // controle
        if (!fin || len > 125) return this._fail(1002);
        if (op === 8) { this.close(1000); return; }
        if (op === 9) this._write(0xA, payload);
        if (op === 10) this.lastPong = Date.now();
        continue;
      }
      if (op === 0) {                          // continuação
        if (!this.frag) return this._fail(1002);
        this.frag.parts.push(payload); this.frag.size += len;
        if (this.frag.size > this.maxPayload) return this._fail(1009);
        if (fin) { const all = Buffer.concat(this.frag.parts); this.frag = null; this._deliver(all); }
      } else if (op === 1) {
        if (this.frag) return this._fail(1002);
        if (fin) this._deliver(payload); else this.frag = { parts: [payload], size: len };
      } else return this._fail(1003);          // binário não é aceito
      if (this.closed) return;
    }
  }
  _deliver(buf) { if (this.onmessage) { try { this.onmessage(buf.toString('utf8')); } catch (e) { log('erro no handler ws:', e.message); } } }
  _write(op, payload) {
    if (this.closed || this.socket.destroyed) return;
    if (this.socket.writableLength > 8 * 1024 * 1024) { this.socket.destroy(); return; }   // consumidor lento
    const n = payload.length;
    let head;
    if (n < 126) head = Buffer.from([0x80 | op, n]);
    else if (n < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | op; head[1] = 126; head.writeUInt16BE(n, 2); }
    else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
    this.socket.write(Buffer.concat([head, payload]));
  }
  send(str) { this._write(1, Buffer.from(str, 'utf8')); }
  ping() { this._write(9, Buffer.alloc(0)); }
  close(code) {
    if (this.closed) return;
    const p = Buffer.alloc(2); p.writeUInt16BE(code || 1000);
    this._write(8, p);
    this.socket.end();
    setTimeout(() => this.socket.destroy(), 1000).unref();
  }
}

// ---------------------------------------------------------------- limites de tentativas de login
const attempts = new Map();   // chave -> {fails, until, first}
function throttled(key) { const a = attempts.get(key); return a && a.until > Date.now(); }
function noteFail(key) {
  const now = Date.now();
  const a = attempts.get(key) || { fails: 0, first: now, until: 0 };
  if (now - a.first > 10 * 60 * 1000) { a.fails = 0; a.first = now; }
  a.fails++;
  if (a.fails >= 5) a.until = now + 5 * 60 * 1000;
  attempts.set(key, a);
}
setInterval(() => { const n = Date.now(); for (const [k, a] of attempts) if (a.until < n && n - a.first > 600000) attempts.delete(k); }, 60000).unref();
const clientIp = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

// ---------------------------------------------------------------- HTTP
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png' };

function secHeaders(req, extra) {
  const host = String(req.headers.host || '').replace(/[^a-zA-Z0-9.\-:\[\]]/g, '');
  const h = {
    'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' wss://${host} ws://${host}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    ...extra,
  };
  if (String(req.headers['x-forwarded-proto'] || '') === 'https') h['Strict-Transport-Security'] = 'max-age=31536000';
  return h;
}
function json(req, res, code, obj) {
  res.writeHead(code, secHeaders(req, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }));
  res.end(JSON.stringify(obj));
}
function readBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on('data', d => { size += d.length; if (size > limit) { reject(new Error('grande')); req.destroy(); } else parts.push(d); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch { reject(new Error('json')); } });
    req.on('error', reject);
  });
}
function authReq(req) {
  const h = String(req.headers.authorization || '');
  const p = h.startsWith('Bearer ') ? verifyToken(h.slice(7)) : null;
  if (!p) return null;
  const u = users[p.u];
  if (!u || u.disabled || u.tv !== p.v) return null;
  return { name: p.u, ...u };
}

const validName = s => typeof s === 'string' && /^[A-Za-z0-9_.-]{3,32}$/.test(s);
const validRole = r => Object.prototype.hasOwnProperty.call(ROLE_RANK, r);
function cleanComputers(arr) {
  if (!Array.isArray(arr)) return [];
  if (arr.includes('*')) return ['*'];
  return arr.filter(x => typeof x === 'string' && computers[x]);
}
const publicUser = (name, u) => ({ name, role: u.role, computers: u.computers, disabled: !!u.disabled, created: u.created });

async function api(req, res, url) {
  const route = req.method + ' ' + url.pathname;

  if (route === 'POST /api/login') {
    const ip = clientIp(req);
    let b; try { b = await readBody(req); } catch { return json(req, res, 400, { error: 'Pedido inválido.' }); }
    const name = clip(b.user, 64), key = ip + '|' + name.toLowerCase();
    if (throttled(key) || throttled(ip + '|*')) return json(req, res, 429, { error: 'Muitas tentativas. Aguarde alguns minutos.' });
    const u = users[name];
    // sempre gasta o mesmo tempo, exista o usuário ou não
    const ok = u ? await checkPassword(clip(b.password, 200), u) : (await scrypt('x', 'x', 64), false);
    if (!u || !ok || u.disabled) { noteFail(key); noteFail(ip + '|*'); audit(name, 'login.falhou', { ip }); return json(req, res, 401, { error: 'Usuário ou senha inválidos.' }); }
    audit(name, 'login', { ip });
    const token = signToken({ u: name, v: u.tv, exp: Date.now() + SESSION_MS });
    return json(req, res, 200, { token, me: { name, role: u.role } });
  }

  const me = authReq(req);
  if (!me) return json(req, res, 401, { error: 'Sessão expirada. Entre de novo.' });

  if (route === 'GET /api/me') return json(req, res, 200, { name: me.name, role: me.role });

  if (route === 'POST /api/password') {
    let b; try { b = await readBody(req); } catch { return json(req, res, 400, { error: 'Pedido inválido.' }); }
    if (!(await checkPassword(clip(b.old, 200), users[me.name]))) return json(req, res, 403, { error: 'Senha atual incorreta.' });
    if (clip(b.next, 200).length < 8) return json(req, res, 400, { error: 'A nova senha precisa ter 8+ caracteres.' });
    Object.assign(users[me.name], await hashPassword(b.next)); users[me.name].tv++; saveUsers();
    audit(me.name, 'senha.trocada', {});
    return json(req, res, 200, { ok: true, token: signToken({ u: me.name, v: users[me.name].tv, exp: Date.now() + SESSION_MS }) });
  }

  // ---- administração (só dono)
  if (url.pathname.startsWith('/api/admin/')) {
    if (me.role !== 'owner') return json(req, res, 403, { error: 'Só o dono pode fazer isso.' });
    const parts = url.pathname.split('/').slice(3);   // ['users', nome] | ['computers', id, 'rotate']
    let b = {};
    if (req.method === 'POST' || req.method === 'PUT') { try { b = await readBody(req); } catch { return json(req, res, 400, { error: 'Pedido inválido.' }); } }

    if (parts[0] === 'users') {
      if (req.method === 'GET' && parts.length === 1)
        return json(req, res, 200, { users: Object.entries(users).map(([n, u]) => publicUser(n, u)), computers: Object.entries(computers).map(([id, c]) => ({ id, name: c.name })) });
      if (req.method === 'POST' && parts.length === 1) {
        if (!validName(b.name)) return json(req, res, 400, { error: 'Nome: 3 a 32 letras, números, ponto, traço ou _.' });
        if (users[b.name]) return json(req, res, 400, { error: 'Esse usuário já existe.' });
        if (clip(b.password, 200).length < 8) return json(req, res, 400, { error: 'A senha precisa ter 8+ caracteres.' });
        if (!validRole(b.role)) return json(req, res, 400, { error: 'Papel inválido.' });
        users[b.name] = { ...(await hashPassword(b.password)), role: b.role, computers: b.role === 'owner' ? ['*'] : cleanComputers(b.computers), disabled: false, tv: 1, created: Date.now() };
        saveUsers(); audit(me.name, 'usuario.criado', { alvo: b.name, role: b.role });
        return json(req, res, 200, { ok: true });
      }
      const target = users[parts[1]];
      if (parts.length === 2 && !target) return json(req, res, 404, { error: 'Usuário não encontrado.' });
      if (req.method === 'PUT' && parts.length === 2) {
        const owners = Object.values(users).filter(u => u.role === 'owner' && !u.disabled).length;
        if (b.role !== undefined) {
          if (!validRole(b.role)) return json(req, res, 400, { error: 'Papel inválido.' });
          if (target.role === 'owner' && b.role !== 'owner' && owners <= 1) return json(req, res, 400, { error: 'Precisa existir ao menos um dono.' });
          target.role = b.role;
        }
        if (b.computers !== undefined) target.computers = target.role === 'owner' ? ['*'] : cleanComputers(b.computers);
        if (b.disabled !== undefined) {
          if (b.disabled && parts[1] === me.name) return json(req, res, 400, { error: 'Você não pode desativar a si mesmo.' });
          target.disabled = !!b.disabled;
        }
        if (b.password !== undefined) {
          if (clip(b.password, 200).length < 8) return json(req, res, 400, { error: 'A senha precisa ter 8+ caracteres.' });
          Object.assign(target, await hashPassword(b.password));
        }
        target.tv++;          // derruba as sessões abertas desse usuário
        saveUsers(); audit(me.name, 'usuario.alterado', { alvo: parts[1] }); dropBrowsersOf(parts[1]);
        return json(req, res, 200, { ok: true });
      }
      if (req.method === 'DELETE' && parts.length === 2) {
        if (parts[1] === me.name) return json(req, res, 400, { error: 'Você não pode apagar a si mesmo.' });
        delete users[parts[1]]; saveUsers(); audit(me.name, 'usuario.apagado', { alvo: parts[1] }); dropBrowsersOf(parts[1]);
        return json(req, res, 200, { ok: true });
      }
    }

    if (parts[0] === 'computers') {
      if (req.method === 'POST' && parts.length === 1) {
        const name = clip(b.name, 40).trim();
        if (name.length < 2) return json(req, res, 400, { error: 'Dê um nome ao computador.' });
        const id = crypto.randomBytes(4).toString('hex'), secret = crypto.randomBytes(24).toString('base64url');
        computers[id] = { name, secretHash: sha256(secret), created: Date.now() };
        saveComputers(); audit(me.name, 'computador.criado', { id, name }); broadcastComputers();
        return json(req, res, 200, { id, name, token: id + '.' + secret });   // o token só aparece agora
      }
      const c = computers[parts[1]];
      if (!c) return json(req, res, 404, { error: 'Computador não encontrado.' });
      if (req.method === 'POST' && parts[2] === 'rotate') {
        if (c.static) return json(req, res, 400, { error: 'Computador fixo (variável COMPUTERS): troque o segredo lá.' });
        const secret = crypto.randomBytes(24).toString('base64url');
        c.secretHash = sha256(secret); saveComputers(); dropAgent(parts[1]);
        audit(me.name, 'computador.token_novo', { id: parts[1] });
        return json(req, res, 200, { id: parts[1], name: c.name, token: parts[1] + '.' + secret });
      }
      if (req.method === 'DELETE' && parts.length === 2) {
        if (c.static) return json(req, res, 400, { error: 'Computador fixo (variável COMPUTERS): remova de lá.' });
        delete computers[parts[1]]; saveComputers(); dropAgent(parts[1]);
        chat.delete(parts[1]); stateCache.delete(parts[1]); chatDirty = true;
        for (const u of Object.values(users)) u.computers = (u.computers || []).filter(x => x !== parts[1]);
        saveUsers(); audit(me.name, 'computador.apagado', { id: parts[1] }); broadcastComputers();
        return json(req, res, 200, { ok: true });
      }
    }
    return json(req, res, 404, { error: 'Não encontrado.' });
  }
  return json(req, res, 404, { error: 'Não encontrado.' });
}

function dropBrowsersOf(name) { for (const b of browsers) if (b.name === name) b.ws.close(4001); }
function dropAgent(id) { const a = agents.get(id); if (a) a.ws.close(4002); }

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, secHeaders(req, { 'Content-Type': 'text/plain' })); return res.end('Não encontrado'); }
    res.writeHead(200, secHeaders(req, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }));
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400); return res.end(); }
  if (url.pathname === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (url.pathname.startsWith('/api/')) {
    return api(req, res, url).catch(e => { log('erro api:', e.message); if (!res.headersSent) json(req, res, 500, { error: 'Erro interno.' }); });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  serveStatic(req, res, url);
});

// ---------------------------------------------------------------- WebSocket: upgrade
server.on('upgrade', (req, socket) => {
  const url = new URL(req.url, 'http://x');
  const key = req.headers['sec-websocket-key'];
  const origin = req.headers.origin;
  if (url.pathname !== '/ws' || !key || String(req.headers.upgrade).toLowerCase() !== 'websocket') { socket.destroy(); return; }
  if (origin) {   // navegador: a origem precisa ser este mesmo site
    let oh = ''; try { oh = new URL(origin).host; } catch { /* inválida */ }
    if (oh !== req.headers.host) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return; }
  }
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');

  const ip = clientIp(req);
  const ws = new WS(socket, 8 * 1024);   // antes de autenticar: só mensagens pequenas
  let who = null;   // { kind:'agent'|'browser', ... }
  const timer = setTimeout(() => { if (!who) ws.close(4003); }, 10000);

  ws.onmessage = async text => {
    let m; try { m = JSON.parse(text); } catch { return ws.close(1003); }
    if (!m || typeof m.t !== 'string') return;
    if (!who) {                         // primeira mensagem = autenticação
      clearTimeout(timer);
      if (m.t === 'hello') return agentHello(ws, m, ip, w => { who = w; });
      if (m.t === 'auth') return browserAuth(ws, m, ip, w => { who = w; });
      return ws.close(4003);
    }
    if (who.kind === 'agent') onAgentMessage(who, m);
    else onBrowserMessage(who, m);
  };
  ws.onclose = () => {
    clearTimeout(timer);
    if (!who) return;
    if (who.kind === 'agent') {
      if (agents.get(who.id)?.ws === ws) {
        agents.delete(who.id); lastSeen.set(who.id, Date.now());
        toBrowsers(who.id, 'chat', { t: 'presence', c: who.id, online: false, lastSeen: Date.now() });
        log('agente saiu:', computers[who.id]?.name || who.id);
      }
    } else browsers.delete(who);
  };
});

// ---------------------------------------------------------------- agente
function agentHello(ws, m, ip, setWho) {
  const tok = clip(m.token, 200), i = tok.indexOf('.');
  const id = i > 0 ? tok.slice(0, i) : '', c = computers[id];
  const key = 'agent|' + ip;
  if (throttled(key)) return ws.close(4004);
  if (!c || !safeEq(sha256(tok.slice(i + 1)), c.secretHash)) { noteFail(key); log('agente recusado de', ip); return ws.close(4001); }
  const old = agents.get(id);
  if (old) old.ws.close(4000);        // um agente por computador: o novo substitui o antigo
  const who = { kind: 'agent', id, ws };
  setWho(who);
  ws.maxPayload = MAX_AGENT_PAYLOAD;
  agents.set(id, { ws, version: clip(m.version, 20), pcName: clip(m.pcName, 60), since: Date.now() });
  lastSeen.set(id, Date.now());
  ws.send(JSON.stringify({ t: 'hello.ok', id, name: c.name }));
  toBrowsers(id, 'chat', { t: 'presence', c: id, online: true, lastSeen: Date.now(), version: clip(m.version, 20) });
  log('agente conectado:', c.name, clip(m.version, 20));
}

function onAgentMessage(who, m) {
  const id = who.id;
  lastSeen.set(id, Date.now());
  switch (m.t) {
    case 'ping': return who.ws.send('{"t":"pong"}');
    case 'state': {
      if (!m.state || typeof m.state !== 'object') return;
      const s = JSON.stringify(m.state);
      if (s.length > 400 * 1024) return;
      stateCache.set(id, { state: m.state, at: Date.now() });
      return toBrowsers(id, 'operator', { t: 'state', c: id, state: m.state, at: Date.now() });
    }
    case 'chat.snapshot': {
      if (!Array.isArray(m.convs)) return;
      const map = new Map();
      for (const raw of m.convs.slice(0, MAX_CONVS_PER_PC)) {
        const meta = cleanConvMeta(raw); if (!meta) continue;
        const conv = { ...meta, msgs: [] };
        for (const rm of Array.isArray(raw.msgs) ? raw.msgs.slice(-MAX_MSGS_PER_CONV) : []) { const cm = cleanMsg(rm); if (cm) addMsg(conv, cm); }
        map.set(meta.key, conv);
      }
      chat.set(id, map); chatDirty = true;
      return toBrowsers(id, 'chat', { t: 'chat.convs', c: id, convs: [...map.values()].map(metaOf) });
    }
    case 'chat.conv': {
      const meta = cleanConvMeta(m.conv); if (!meta) return;
      const map = pcChat(id); const conv = map.get(meta.key) || { ...meta, msgs: [] };
      Object.assign(conv, meta); map.set(meta.key, conv); trimConvs(map); chatDirty = true;
      return toBrowsers(id, 'chat', { t: 'chat.conv', c: id, conv: metaOf(conv) });
    }
    case 'chat.msg': {
      const key = clip(m.conv, 160), msg = cleanMsg(m.msg); if (!key || !msg) return;
      const map = pcChat(id); const conv = map.get(key);
      if (!conv) return;                     // a conversa chega antes por chat.conv
      addMsg(conv, msg); chatDirty = true;
      return toBrowsers(id, 'chat', { t: 'chat.msg', c: id, conv: key, msg });
    }
    case 'chat.status': {
      const key = clip(m.conv, 160), mid = clip(m.id, 40), status = clip(m.status, 60);
      const conv = pcChat(id).get(key); const msg = conv && conv.msgs.find(x => x.id === mid);
      if (!msg) return;
      msg.status = status; chatDirty = true;
      return toBrowsers(id, 'chat', { t: 'chat.status', c: id, conv: key, id: mid, status });
    }
    case 'cmd.result': {
      const reqId = clip(m.reqId, 40);
      for (const b of browsers) if (b.pending && b.pending.has(reqId)) {
        const p = b.pending.get(reqId); b.pending.delete(reqId); clearTimeout(p.timer);
        b.ws.send(JSON.stringify({ t: 'cmd.result', reqId, ok: !!m.ok, error: clip(m.error, 300) }));
      }
      return;
    }
    default: return;
  }
}

// ---------------------------------------------------------------- navegador
function browserAuth(ws, m, ip, setWho) {
  const p = verifyToken(clip(m.token, 2000));
  const u = p && users[p.u];
  if (!u || u.disabled || u.tv !== p.v) return ws.close(4001);
  ws.maxPayload = MAX_BROWSER_PAYLOAD;
  const who = { kind: 'browser', ws, name: p.u, role: u.role, computers: u.computers, exp: p.exp, authed: true, pending: new Map(), bucket: 30, bucketAt: Date.now() };
  setWho(who);
  browsers.add(who);
  const left = p.exp - Date.now();
  setTimeout(() => { if (!ws.closed) ws.close(4001); }, Math.min(left, 2 ** 31 - 1)).unref();

  const convs = [];
  for (const [id, map] of chat) if (computers[id] && canSee(who, id)) for (const c of map.values()) convs.push({ c: id, ...metaOf(c) });
  const states = {};
  if (ROLE_RANK[who.role] >= ROLE_RANK.operator)
    for (const [id, s] of stateCache) if (computers[id] && canSee(who, id)) states[id] = { state: s.state, at: s.at };
  ws.send(JSON.stringify({ t: 'init', me: { name: who.name, role: who.role }, computers: computerList(who), convs, states }));
  audit(who.name, 'ws.entrou', { ip });
}

function onBrowserMessage(b, m) {
  // limite de mensagens por segundo
  const now = Date.now();
  b.bucket = Math.min(30, b.bucket + (now - b.bucketAt) / 1000 * 10); b.bucketAt = now;
  if (b.bucket < 1) return;
  b.bucket -= 1;

  // o papel/permissões podem ter mudado desde o login
  const cur = users[b.name];
  if (!cur || cur.disabled) return b.ws.close(4001);
  b.role = cur.role; b.computers = cur.computers;

  switch (m.t) {
    case 'ping': return b.ws.send('{"t":"pong"}');
    case 'chat.open': {
      const id = clip(m.c, 20), key = clip(m.conv, 160);
      if (!canSee(b, id)) return;
      const conv = chat.get(id)?.get(key);
      if (conv) b.ws.send(JSON.stringify({ t: 'chat.full', c: id, conv: { ...metaOf(conv), msgs: conv.msgs } }));
      return;
    }
    case 'cmd': {
      const id = clip(m.c, 20), name = clip(m.name, 40), reqId = clip(m.reqId, 40) || crypto.randomBytes(6).toString('hex');
      const def = COMMANDS[name];
      const fail = error => b.ws.send(JSON.stringify({ t: 'cmd.result', reqId, ok: false, error }));
      if (!def) return fail('Comando não permitido.');
      if (!canSee(b, id)) return fail('Sem acesso a este computador.');
      if (ROLE_RANK[b.role] < ROLE_RANK[def.role]) return fail('Seu papel não permite isso.');
      const agent = agents.get(id);
      if (!agent) return fail('Este computador está offline.');
      const args = def.args(m.args);
      if (typeof args === 'string') return fail(args);
      if (b.pending.size >= 20) return fail('Muitos comandos pendentes.');
      const timer = setTimeout(() => { if (b.pending.delete(reqId)) fail('O computador não respondeu.'); }, 60000);
      b.pending.set(reqId, { timer });
      audit(b.name, 'cmd', { c: id, name, conv: args.conv, login: args.login, min: args.min, max: args.max, on: args.on, kind: args.kind });   // nunca registra senha, caminho nem conteúdo de arquivo
      agent.ws.send(JSON.stringify({ t: 'cmd', reqId, name, args, by: b.name }));
      return;
    }
    default: return;
  }
}

// ---------------------------------------------------------------- manutenção das conexões
setInterval(() => {
  const now = Date.now();
  for (const b of browsers) { if (now - b.ws.lastPong > 90000) b.ws.socket.destroy(); else b.ws.ping(); }
  for (const a of agents.values()) { if (now - a.ws.lastPong > 90000) a.ws.socket.destroy(); else a.ws.ping(); }
}, 30000).unref();

// ---------------------------------------------------------------- início
bootstrap().then(() => {
  server.listen(PORT, () => log('CurseBox Online ouvindo na porta', PORT, '| dados em', DATA_DIR));
}).catch(e => { console.error('Falha ao iniciar:', e.message); process.exit(1); });

module.exports = { server };   // usado pelos testes
