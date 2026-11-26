'use strict';
// Teste ponta a ponta: sobe o servidor, simula agente e navegadores.
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const assert = require('assert');
const PORT = 3999, BASE = 'http://127.0.0.1:' + PORT, WSU = 'ws://127.0.0.1:' + PORT + '/ws';
const DATA = '/tmp/cbdata-' + process.pid;
fs.rmSync(DATA, { recursive: true, force: true });
const env = { ...process.env, PORT: String(PORT), DATA_DIR: DATA, OWNER_USER: 'owner', OWNER_PASS: 'ownerpass1', COMPUTERS: 'Fixo=segredo-fixo-1234567890' };
const srv = spawn('node', ['server.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let srvLog = ''; srv.stdout.on('data', d => srvLog += d); srv.stderr.on('data', d => srvLog += d);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0;
const ok = (name) => { passed++; console.log('  ok  ' + name); };

async function jf(method, path, body, token) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})), headers: r.headers };
}
function client(label) {
  const ws = new WebSocket(WSU);
  const c = { label, msgs: [], closed: null, ws };
  ws.onmessage = e => c.msgs.push(JSON.parse(e.data));
  ws.onclose = e => { c.closed = e.code; };
  c.open = () => new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('erro ws ' + label)); });
  c.send = o => ws.send(JSON.stringify(o));
  c.wait = async (pred, ms = 3000) => { const t = Date.now(); for (;;) { const m = c.msgs.find(pred); if (m) return m; if (Date.now() - t > ms) throw new Error('timeout esperando em ' + label + ': ' + JSON.stringify(c.msgs.slice(-4))); await sleep(20); } };
  c.none = async (pred, ms = 400) => { await sleep(ms); assert(!c.msgs.find(pred), 'não devia ter recebido em ' + label); };
  c.waitClose = async (ms = 3000) => { const t = Date.now(); while (c.closed === null) { if (Date.now() - t > ms) throw new Error('não fechou: ' + label); await sleep(20); } return c.closed; };
  return c;
}
async function browser(token, label) { const c = client(label); await c.open(); c.send({ t: 'auth', token }); return c; }

(async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/healthz'); break; } catch { await sleep(100); } }
  console.log('CurseBox Online — testes');

  // 1. estático + cabeçalhos de segurança
  let r = await fetch(BASE + '/');
  assert.equal(r.status, 200); assert((await r.text()).includes('CurseBox Online'));
  assert(r.headers.get('content-security-policy').includes("script-src 'self'")); assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); ok('site servido com CSP e nosniff');
  r = await fetch(BASE + '/..%2f..%2fserver.js'); assert([403, 404].includes(r.status)); ok('path traversal bloqueado');
  r = await fetch(BASE + '/app.js'); assert.equal(r.status, 200); ok('app.js servido');
  r = await jf('GET', '/api/me'); assert.equal(r.status, 401); ok('API exige login');

  // 2. login
  r = await jf('POST', '/api/login', { user: 'owner', password: 'errada' }); assert.equal(r.status, 401); ok('senha errada = 401');
  r = await jf('POST', '/api/login', { user: 'owner', password: 'ownerpass1' }); assert.equal(r.status, 200);
  const T = r.body.token; assert.equal(r.body.me.role, 'owner'); ok('login do dono');
  r = await jf('GET', '/api/me', null, T + 'x'); assert.equal(r.status, 401); ok('token adulterado recusado');

  // 3. administração
  r = await jf('POST', '/api/admin/computers', { name: 'Casa' }, T); assert.equal(r.status, 200);
  const PC = r.body.id, PCTOK = r.body.token; ok('computador criado, token devolvido');
  r = await jf('POST', '/api/admin/users', { name: 'bia', password: 'bia-senha-1', role: 'chat', computers: [] }, T); assert.equal(r.status, 200);
  r = await jf('POST', '/api/admin/users', { name: 'caio', password: 'caio-senha-1', role: 'operator', computers: [PC] }, T); assert.equal(r.status, 200); ok('usuários chat/operador criados');
  r = await jf('POST', '/api/admin/users', { name: 'x', password: 'abc', role: 'chat' }, T); assert.equal(r.status, 400); ok('validação de usuário/senha');
  const bia = (await jf('POST', '/api/login', { user: 'bia', password: 'bia-senha-1' })).body.token;
  const caio = (await jf('POST', '/api/login', { user: 'caio', password: 'caio-senha-1' })).body.token;
  r = await jf('GET', '/api/admin/users', null, bia); assert.equal(r.status, 403); ok('não-dono não acessa a administração');

  // 4. agente
  let bad = client('agente-ruim'); await bad.open(); bad.send({ t: 'hello', token: PC + '.errado' }); assert.equal(await bad.waitClose(), 4001); ok('agente com token errado é recusado');
  bad = client('agente-sem-hello'); await bad.open(); bad.send({ t: 'state', state: {} }); assert.equal(await bad.waitClose(), 4003); ok('mensagem antes de autenticar é recusada');

  const owner = await browser(T, 'dono');
  const init0 = await owner.wait(m => m.t === 'init');
  assert(init0.computers.find(c => c.id === PC && !c.online)); ok('dono vê o computador offline');

  const agent = client('agente'); await agent.open(); agent.send({ t: 'hello', token: PCTOK, version: '1.3.0', pcName: 'PC-TESTE' });
  await agent.wait(m => m.t === 'hello.ok'); await owner.wait(m => m.t === 'presence' && m.c === PC && m.online); ok('agente conecta e o site vê online');

  const agent2 = client('agente2'); await agent2.open(); agent2.send({ t: 'hello', token: PCTOK, version: '1.3.0' });
  await agent2.wait(m => m.t === 'hello.ok'); assert.equal(await agent.waitClose(), 4000); ok('segundo agente do mesmo computador substitui o primeiro');
  const A = agent2;

  // 5. estado + chat
  const biaWs = await browser(bia, 'bia'), caioWs = await browser(caio, 'caio');
  await biaWs.wait(m => m.t === 'init'); const caioInit = await caioWs.wait(m => m.t === 'init');
  assert.equal(caioInit.computers.length, 1); ok('operador vê só o computador liberado');
  const biaInit = await biaWs.wait(m => m.t === 'init'); assert.equal(biaInit.computers.length, 0); ok('usuário sem computadores não vê nenhum');

  A.send({ t: 'state', state: { v: '1.3.0', header: { accounts: 1, open: 1, status: 'ok' }, accounts: [{ login: 'a@b', status: 'x' }] } });
  await owner.wait(m => m.t === 'state'); await caioWs.wait(m => m.t === 'state'); ok('estado chega ao dono e ao operador');
  await biaWs.none(m => m.t === 'state'); ok('papel "chat" NÃO recebe estado das contas');

  const conv = { key: 'lulu-area52|bob', character: 'Lulu-Area52', peer: 'Bob', peerFull: 'Bob-Area52', faction: 'Horda', unread: 1, lastTime: Date.now(), lastPreview: 'oi', hasGM: false };
  A.send({ t: 'chat.snapshot', convs: [{ ...conv, msgs: [{ id: 'm1', time: Date.now() - 1000, kind: 'Incoming', text: 'oi <img src=x onerror=alert(1)>', gm: false, status: '' }] }] });
  const cc = await owner.wait(m => m.t === 'chat.convs'); assert.equal(cc.convs.length, 1); ok('snapshot de chat chega ao dono');
  await biaWs.none(m => m.t === 'chat.convs'); ok('usuário sem acesso não recebe o chat');
  owner.send({ t: 'chat.open', c: PC, conv: conv.key });
  const full = await owner.wait(m => m.t === 'chat.full'); assert.equal(full.conv.msgs.length, 1); assert(full.conv.msgs[0].text.includes('<img')); ok('histórico da conversa abre (texto bruto, escapado no site)');
  A.send({ t: 'chat.msg', conv: conv.key, msg: { id: 'm2', time: Date.now(), kind: 'Incoming', text: 'tem gold?', gm: false, status: '' } });
  await owner.wait(m => m.t === 'chat.msg' && m.msg.id === 'm2'); await caioWs.wait(m => m.t === 'chat.msg' && m.msg.id === 'm2'); ok('mensagem nova chega em tempo real');
  A.send({ t: 'chat.msg', conv: conv.key, msg: { id: 'm2', time: Date.now(), kind: 'Incoming', text: 'tem gold?', gm: false, status: '' } });
  A.send({ t: 'chat.status', conv: conv.key, id: 'm2', status: '✓ entregue' });
  await owner.wait(m => m.t === 'chat.status'); ok('status de mensagem atualiza');

  // 6. comandos
  owner.send({ t: 'cmd', c: PC, name: 'chat.send', args: { conv: conv.key, text: 'tenho sim' }, reqId: 'r1' });
  const cmd = await A.wait(m => m.t === 'cmd'); assert.equal(cmd.name, 'chat.send'); assert.equal(cmd.args.text, 'tenho sim'); assert.equal(cmd.by, 'owner'); ok('comando chat.send chega ao agente com o autor');
  A.send({ t: 'cmd.result', reqId: cmd.reqId, ok: true });
  const res = await owner.wait(m => m.t === 'cmd.result' && m.reqId === 'r1'); assert.equal(res.ok, true); ok('resultado volta ao navegador certo');
  caioWs.send({ t: 'cmd', c: PC, name: 'macro.toggle', args: {}, reqId: 'r2' });
  assert.equal((await caioWs.wait(m => m.t === 'cmd.result' && m.reqId === 'r2')).ok, false); ok('comando fora da lista branca é negado');
  // Etapa 2: comandos das contas (operador)
  caioWs.send({ t: 'cmd', c: PC, name: 'login.all', args: { evil: 'x', min: 1 }, reqId: 's1' });
  const s1 = await A.wait(m => m.t === 'cmd' && m.reqId === 's1'); assert.equal(s1.name, 'login.all'); assert.deepEqual(s1.args, {}); assert.equal(s1.by, 'caio'); ok('operador manda "Logar contas" e argumentos extras são descartados');
  caioWs.send({ t: 'cmd', c: PC, name: 'acc.macro', args: { login: 'conta@x' }, reqId: 's2' });
  const s2 = await A.wait(m => m.t === 'cmd' && m.reqId === 's2'); assert.deepEqual(s2.args, { login: 'conta@x' }); ok('comando por conta leva só o login');
  caioWs.send({ t: 'cmd', c: PC, name: 'acc.macro', args: {}, reqId: 's3' });
  assert.equal((await caioWs.wait(m => m.t === 'cmd.result' && m.reqId === 's3')).ok, false); ok('comando de conta sem login é recusado');
  caioWs.send({ t: 'cmd', c: PC, name: 'macro.apply', args: { min: 30, max: 20 }, reqId: 's4' });
  assert.equal((await caioWs.wait(m => m.t === 'cmd.result' && m.reqId === 's4')).ok, false); ok('intervalo de macro inválido é recusado no servidor');
  caioWs.send({ t: 'cmd', c: PC, name: 'macro.apply', args: { min: 20, max: 25 }, reqId: 's5' });
  const s5 = await A.wait(m => m.t === 'cmd' && m.reqId === 's5'); assert.deepEqual(s5.args, { min: 20, max: 25 }); ok('intervalo de macro válido chega ao agente');
  caioWs.send({ t: 'cmd', c: PC, name: 'chat.focusmode', args: { on: 'sim', x: 1 }, reqId: 'f1' });
  const f1 = await A.wait(m => m.t === 'cmd' && m.reqId === 'f1'); assert.deepEqual(f1.args, { on: false }); ok('"trazer janela" só aceita booleano de verdade');
  caioWs.send({ t: 'cmd', c: PC, name: 'chat.focus', args: { conv: conv.key }, reqId: 'f2' });
  await A.wait(m => m.t === 'cmd' && m.reqId === 'f2'); ok('operador pode focar a janela do chat');
  caioWs.send({ t: 'cmd', c: PC, name: 'acc.interval', args: { login: 'conta@x', min: 22, max: 25, extra: 1 }, reqId: 'i1' });
  const i1 = await A.wait(m => m.t === 'cmd' && m.reqId === 'i1'); assert.deepEqual(i1.args, { login: 'conta@x', min: 22, max: 25 }); ok('intervalo por conta leva só login, mínimo e máximo');
  caioWs.send({ t: 'cmd', c: PC, name: 'acc.interval', args: { login: 'conta@x', min: 25, max: 22 }, reqId: 'i2' });
  assert.equal((await caioWs.wait(m => m.t === 'cmd.result' && m.reqId === 'i2')).ok, false); ok('intervalo por conta inválido é recusado');
  for (const n of ['acc.login', 'acc.up', 'acc.down', 'acc.close']) {
    caioWs.send({ t: 'cmd', c: PC, name: n, args: { login: 'conta@x' }, reqId: 'x' + n });
    const x = await A.wait(m => m.t === 'cmd' && m.reqId === 'x' + n); assert.deepEqual(x.args, { login: 'conta@x' });
  } ok('▶ ▲ ▼ ✖ por conta chegam ao agente só com o login');
  caioWs.send({ t: 'cmd', c: PC, name: 'clients.close', args: {}, reqId: 's6' });
  assert.equal((await caioWs.wait(m => m.t === 'cmd.result' && m.reqId === 's6')).ok, false); ok('nome inventado "clients.close" não existe na lista');

  // Etapa 3 (1.5.0): todos os botões
  caioWs.send({ t: 'cmd', c: PC, name: 'clients.closeall', args: { x: 1 }, reqId: 'e1' });
  const e1 = await A.wait(m => m.t === 'cmd' && m.reqId === 'e1'); assert.deepEqual(e1.args, {}); ok('operador manda "Fechar todos" (sem argumentos)');
  caioWs.send({ t: 'cmd', c: PC, name: 'macro.cyclestart', args: { s1: 60, s2: 30, s3: 60, s4: 1920, z: 9 }, reqId: 'e2' });
  const e2 = await A.wait(m => m.t === 'cmd' && m.reqId === 'e2'); assert.deepEqual(e2.args, { s1: 60, s2: 30, s3: 60, s4: 1920 }); ok('ciclo: 4 tempos válidos chegam ao agente');
  for (const bad of [{ s1: 0, s2: 30, s3: 60, s4: 1 }, { s1: 1, s2: 2, s3: 3, s4: 604801 }, { s1: 1.5, s2: 2, s3: 3, s4: 4 }, { s1: 1, s2: 2, s3: 3 }]) {
    caioWs.send({ t: 'cmd', c: PC, name: 'macro.cyclestart', args: bad, reqId: 'e3' });
    assert.equal((await caioWs.wait(m => m.t === 'cmd.result' && m.reqId === 'e3')).ok, false); caioWs.msgs = caioWs.msgs.filter(m => m.reqId !== 'e3');
  } ok('ciclo: tempos inválidos são recusados');
  caioWs.send({ t: 'cmd', c: PC, name: 'app.volume', args: { value: 70 }, reqId: 'e4' });
  assert.deepEqual((await A.wait(m => m.t === 'cmd' && m.reqId === 'e4')).args, { value: 70 });
  caioWs.send({ t: 'cmd', c: PC, name: 'app.volume', args: { value: 101 }, reqId: 'e5' });
  assert.equal((await caioWs.wait(m => m.t === 'cmd.result' && m.reqId === 'e5')).ok, false); ok('volume 0–100 validado no servidor');
  for (const n of ['app.flash', 'app.testsound']) { caioWs.send({ t: 'cmd', c: PC, name: n, args: {}, reqId: 'y' + n }); await A.wait(m => m.t === 'cmd' && m.reqId === 'y' + n); } ok('operador pode Piscar e Testar som');
  caioWs.send({ t: 'cmd', c: PC, name: 'app.sound', args: { name: 'Ping' }, reqId: 'e6' });
  assert.deepEqual((await A.wait(m => m.t === 'cmd' && m.reqId === 'e6')).args, { name: 'Ping' }); ok('operador troca o som');
  // ações só do dono: o operador é barrado
  const ownerOnly = [['acc.add', { login: 'a', password: 'b' }], ['acc.remove', { login: 'a' }], ['acc.clear', {}], ['app.update', {}], ['app.wowexe', { path: 'C:\\x\\Wow.exe' }],
    ['app.errremove', { kind: 'normal', index: 0 }], ['app.upload', { kind: 'wav', data: 'UklGRgAAAAAAAAAAAAAAAAAAAAAAAAAA' }]];
  for (const [n, a] of ownerOnly) {
    caioWs.send({ t: 'cmd', c: PC, name: n, args: a, reqId: 'o' + n });
    const rr = await caioWs.wait(m => m.t === 'cmd.result' && m.reqId === 'o' + n); assert.equal(rr.ok, false); assert(/papel/i.test(rr.error), n);
  } ok('operador NÃO consegue: nova conta, excluir, atualizar, Wow.exe, enviar arquivos, remover prints');
  owner.send({ t: 'cmd', c: PC, name: 'acc.add', args: { login: ' conta nova ', password: 'S3nha!forte', extra: 1 }, reqId: 'a1' });
  const a1 = await A.wait(m => m.t === 'cmd' && m.reqId === 'a1'); assert.deepEqual(a1.args, { login: 'conta nova', password: 'S3nha!forte' }); ok('dono cadastra conta (login limpo, senha chega ao agente)');
  owner.send({ t: 'cmd', c: PC, name: 'acc.add', args: { login: 'x', password: 'p'.repeat(129) }, reqId: 'a2' });
  assert.equal((await owner.wait(m => m.t === 'cmd.result' && m.reqId === 'a2')).ok, false);
  owner.send({ t: 'cmd', c: PC, name: 'acc.add', args: { login: '', password: 'abc' }, reqId: 'a3' });
  assert.equal((await owner.wait(m => m.t === 'cmd.result' && m.reqId === 'a3')).ok, false); ok('nova conta: login vazio e senha enorme são recusados');
  const audit = fs.readFileSync(DATA + '/audit.log', 'utf8');
  assert(!audit.includes('S3nha!forte'), 'senha vazou no log'); assert(audit.includes('acc.add')); ok('a senha da conta NUNCA aparece no log de auditoria');
  owner.send({ t: 'cmd', c: PC, name: 'app.upload', args: { kind: 'preLogin', data: Buffer.from(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(200)])).toString('base64') }, reqId: 'u1' });
  const u1 = await A.wait(m => m.t === 'cmd' && m.reqId === 'u1'); assert.equal(u1.args.kind, 'preLogin'); ok('dono envia print (upload chega ao agente)');
  for (const bad of [{ kind: '../../x', data: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAA' }, { kind: 'wav', data: 'não é base64!!' }, { kind: 'wav', data: 'A'.repeat(420001) }]) {
    owner.send({ t: 'cmd', c: PC, name: 'app.upload', args: bad, reqId: 'u2' });
    assert.equal((await owner.wait(m => m.t === 'cmd.result' && m.reqId === 'u2')).ok, false); owner.msgs = owner.msgs.filter(m => m.reqId !== 'u2');
  } ok('upload: destino inventado, base64 inválido e arquivo grande demais são recusados');
  const audit2 = fs.readFileSync(DATA + '/audit.log', 'utf8'); assert(!audit2.includes('AAAAAAAAAAAA')); ok('conteúdo de arquivo enviado não vai para o log');
  owner.send({ t: 'cmd', c: PC, name: 'app.wowexe', args: { path: 'D:\\Jogos\\_retail_\\Wow.exe' }, reqId: 'w1' });
  assert.equal((await A.wait(m => m.t === 'cmd' && m.reqId === 'w1')).args.path, 'D:\\Jogos\\_retail_\\Wow.exe'); ok('dono define o caminho do Wow.exe');
  for (const n of ['acc.remove', 'acc.clear', 'app.update']) { owner.send({ t: 'cmd', c: PC, name: n, args: n === 'acc.remove' ? { login: 'conta@x' } : {}, reqId: 'z' + n }); await A.wait(m => m.t === 'cmd' && m.reqId === 'z' + n); } ok('dono: excluir conta, excluir todas e atualizar chegam ao agente');
  biaWs.send({ t: 'cmd', c: PC, name: 'chat.send', args: { conv: conv.key, text: 'oi' }, reqId: 'r3' });
  assert.equal((await biaWs.wait(m => m.t === 'cmd.result' && m.reqId === 'r3')).ok, false); ok('usuário sem acesso ao computador não manda comando');

  // 7. dar acesso à bia (papel chat) e mudar permissão ao vivo
  r = await jf('PUT', '/api/admin/users/bia', { computers: [PC] }, T); assert.equal(r.status, 200);
  assert.equal(await biaWs.waitClose(), 4001); ok('alterar o usuário derruba a sessão dele');
  const bia2 = (await jf('POST', '/api/login', { user: 'bia', password: 'bia-senha-1' })).body.token;
  const biaWs2 = await browser(bia2, 'bia2'); const bi2 = await biaWs2.wait(m => m.t === 'init'); assert.equal(bi2.computers.length, 1); assert.equal(bi2.convs.length, 1); assert.deepEqual(bi2.states, {}); ok('papel "chat" com acesso vê o chat mas não as contas');
  biaWs2.send({ t: 'cmd', c: PC, name: 'chat.send', args: { conv: conv.key, text: 'resposta da bia' }, reqId: 'r4' });
  const c4 = await A.wait(m => m.t === 'cmd' && m.reqId === 'r4'); assert.equal(c4.by, 'bia'); ok('usuário "chat" consegue responder whisper');

  biaWs2.send({ t: 'cmd', c: PC, name: 'chat.buyer', args: { conv: conv.key }, reqId: 'b1' });
  const b1 = await A.wait(m => m.t === 'cmd' && m.reqId === 'b1'); assert.equal(b1.name, 'chat.buyer'); assert.deepEqual(b1.args, { conv: conv.key }); ok('papel "chat" pode pedir Buyer status');
  biaWs2.send({ t: 'cmd', c: PC, name: 'chat.readall', args: {}, reqId: 'b2' });
  await A.wait(m => m.t === 'cmd' && m.reqId === 'b2'); ok('papel "chat" pode pedir "Ler todas agora"');
  biaWs2.send({ t: 'cmd', c: PC, name: 'chat.focus', args: { conv: conv.key }, reqId: 'b3' });
  assert.equal((await biaWs2.wait(m => m.t === 'cmd.result' && m.reqId === 'b3')).ok, false); ok('papel "chat" NÃO pode focar a janela do PC');
  biaWs2.send({ t: 'cmd', c: PC, name: 'login.all', args: {}, reqId: 's7' });
  const s7 = await biaWs2.wait(m => m.t === 'cmd.result' && m.reqId === 's7'); assert.equal(s7.ok, false); assert(/papel/i.test(s7.error)); ok('papel "chat" não consegue mandar comandos de contas');

  // 8. limites e segurança
  const big = client('grande'); await big.open(); big.send({ t: 'auth', token: T });
  await big.wait(m => m.t === 'init'); big.ws.send(JSON.stringify({ t: 'ping', pad: 'x'.repeat(800000) })); assert.equal(await big.waitClose(), 1009); ok('mensagem gigante do navegador é cortada (1009)');
  // origem diferente
  const code = await new Promise(res => {
    const rq = http.request({ host: '127.0.0.1', port: PORT, path: '/ws', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', Origin: 'http://evil.example' } });
    rq.on('response', rs => res(rs.statusCode)); rq.on('upgrade', () => res(101)); rq.on('error', () => res(0)); rq.end();
  });
  assert.equal(code, 403); ok('WebSocket de outra origem (site malicioso) é recusado');
  // força bruta
  let last; for (let i = 0; i < 6; i++) last = await jf('POST', '/api/login', { user: 'caio', password: 'x' + i });
  assert.equal(last.status, 429); ok('força bruta de login é limitada (429)');

  // 9. desativar usuário derruba a sessão; apagar computador limpa tudo
  r = await jf('PUT', '/api/admin/users/caio', { disabled: true }, T);
  assert.equal(await caioWs.waitClose(), 4001); ok('usuário desativado é desconectado');
  r = await jf('DELETE', '/api/admin/computers/' + PC, null, T); assert.equal(r.status, 200);
  assert.equal(await A.waitClose(), 4002); ok('apagar o computador desconecta o agente');
  r = await jf('POST', '/api/admin/computers/' + PC + '/rotate', null, T); assert.equal(r.status, 404); ok('computador apagado não existe mais');

  // 10. computador fixo por variável de ambiente
  const list = (await owner.wait(m => m.t === 'computers')).list; assert(list.find(c => c.static && c.name === 'Fixo')); ok('computador fixo (COMPUTERS) aparece');
  const fixId = list.find(c => c.static).id;
  const fx = client('fixo'); await fx.open(); fx.send({ t: 'hello', token: fixId + '.segredo-fixo-1234567890' }); await fx.wait(m => m.t === 'hello.ok'); ok('agente do computador fixo conecta');

  console.log(`\n${passed} verificações OK`);
})().then(() => { srv.kill(); process.exit(0); }).catch(e => { console.error('\nFALHOU:', e.message); console.error(srvLog.split('\n').slice(-12).join('\n')); srv.kill(); process.exit(1); });
