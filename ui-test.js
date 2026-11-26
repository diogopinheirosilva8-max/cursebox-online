'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const assert = require('assert');
const { chromium } = require('playwright');
const PORT = 3998, BASE = 'http://127.0.0.1:' + PORT, WSU = 'ws://127.0.0.1:' + PORT + '/ws';
const DATA = '/tmp/cbdata-ui-' + process.pid; fs.rmSync(DATA, { recursive: true, force: true });
const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, OWNER_USER: 'owner', OWNER_PASS: 'ownerpass1' }, stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let n = 0; const ok = s => { n++; console.log('  ok  ' + s); };
const jf = async (m, p, b, t) => { const r = await fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: b ? JSON.stringify(b) : undefined }); return r.json(); };

(async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/healthz'); break; } catch { await sleep(100); } }
  const T = (await jf('POST', '/api/login', { user: 'owner', password: 'ownerpass1' })).token;
  const pc1 = await jf('POST', '/api/admin/computers', { name: 'Casa' }, T);
  const pc2 = await jf('POST', '/api/admin/computers', { name: 'Servidor 2' }, T);
  const mkAgent = async (pc, state, convs) => {
    const ws = new WebSocket(WSU); await new Promise(r => ws.onopen = r);
    const got = []; ws.onmessage = e => got.push(JSON.parse(e.data));
    ws.send(JSON.stringify({ t: 'hello', token: pc.token, version: '1.3.0' })); await sleep(150);
    ws.send(JSON.stringify({ t: 'state', state })); ws.send(JSON.stringify({ t: 'chat.snapshot', convs })); return { ws, got };
  };
  const now = Date.now();
  const acc = (i, over) => ({ i, login: 'conta' + i + '@mail.com', open: true, status: '[ ✅ Em Jogo ]', statusColor: '#2eb82e', macroOn: i % 2 === 0, macroRunning: i % 4 === 0, macroInfo: 'ok', min: 22, max: 25, notif: false, charSelect: false, loginScreen: false,
    bridge: { character: 'Luly-Stormrage', faction: 'Aliança', factionColor: '#3fa7ff', sub: 'ATIVA', subColor: '#2eb82e', silence: 'NÃO', silenceColor: '#2eb82e', signal: '📡 lido às 12:00', signalColor: '#2eb82e' }, ...over });
  const state1 = { v: '1.3.0', header: { accounts: 4, open: 4, status: 'SINCRONIZAÇÃO: 4 janela(s) vinculada(s)', statusColor: '#2eb82e', macroOn: 2, macroOff: 2, macroMin: 'mín. 20 s', cycle: '● 1/4 ON 0:42', busy: { on: false } },
    realms: { horde: [{ realm: 'Area 52', count: 1, tip: 'x' }], alliance: [{ realm: 'Stormrage', count: 3, tip: 'y' }], info: '4 reino(s)' },
    accounts: [acc(0), acc(1, { loginScreen: true, status: '[ 🔑 Tela de Login ]', statusColor: '#ffb800' }), acc(2, { charSelect: true }), acc(3, { notif: true, status: '[ 💬 WHISPER ]', statusColor: '#00ffcc' })] };
  const mkConv = (c, peer, text, unread) => ({ key: c + '|' + peer, character: c, peer, peerFull: peer + '-Area52', faction: 'Horda', unread, lastTime: now, lastPreview: text, hasGM: false,
    msgs: [{ id: 'a' + peer, time: now - 5000, kind: 'Incoming', text, gm: false, status: '' }, { id: 'b' + peer, time: now - 3000, kind: 'Outgoing', text: 'resposta', gm: false, status: '✓ entregue' }] });
  const A1 = await mkAgent(pc1, state1, [mkConv('Luly-Stormrage', 'Bob', 'oi <img src=x onerror="window.__xss=1"> tem gold?', 2), mkConv('Luly-Stormrage', 'Ana', 'preço?', 0)]);
  const A2 = await mkAgent(pc2, { ...state1, header: { ...state1.header, accounts: 9, open: 9 } }, [mkConv('Zed-Azralon', 'Carl', 'quanto custa', 1)]);
  A1.ws.onmessage = e => A1.got.push(JSON.parse(e.data));

  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
  const errors = []; page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); }); page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  let dialogs = 0, confirms = []; page.on('dialog', d => { if (d.type() === 'confirm') { confirms.push(d.message()); d.accept(); } else { dialogs++; d.dismiss(); } });
  await page.goto(BASE);
  await page.fill('#lUser', 'owner'); await page.fill('#lPass', 'ownerpass1'); await page.click('#loginForm button');
  await page.waitForSelector('#appView:not(.hidden)'); ok('login pelo site');
  await page.waitForSelector('.conv'); assert.equal(await page.locator('.conv').count(), 3); ok('chat global mostra conversas dos 2 computadores');
  assert((await page.locator('#chatBadge').textContent()) === '3'); ok('contador de não lidas somado (3)');
  await page.selectOption('#convPc', { label: 'Servidor 2' }); assert.equal(await page.locator('.conv').count(), 1); ok('filtro por computador');
  await page.selectOption('#convPc', ''); await page.fill('#convSearch', 'ana'); assert.equal(await page.locator('.conv').count(), 1); await page.fill('#convSearch', ''); ok('busca por comprador');
  await page.locator('.conv', { hasText: 'Bob' }).click(); await page.waitForSelector('.bubble');
  assert.equal(await page.locator('.bubble').count(), 2); ok('abre a conversa e carrega o histórico');
  assert.equal(await page.evaluate(() => window.__xss), undefined); assert.equal(await page.locator('.bubble img').count(), 0); ok('HTML malicioso do jogador NÃO executa (texto puro)');
  const bubbleText = await page.locator('.bubble.in').first().textContent(); assert(bubbleText.includes('<img')); ok('texto aparece literal, como digitado');
  // enviar resposta: o agente 1 recebe o comando e confirma
  await page.fill('#sendText', 'tenho sim'); await page.click('#sendBtn');
  await sleep(400); const cmd = A1.got.find(m => m.t === 'cmd' && m.name === 'chat.send'); assert(cmd && cmd.args.text === 'tenho sim'); ok('resposta digitada no site chega ao CurseBox certo');
  A1.ws.send(JSON.stringify({ t: 'cmd.result', reqId: cmd.reqId, ok: true })); await sleep(300);
  assert((await page.locator('#sendInfo').textContent()).includes('Enviado')); ok('confirmação volta para a tela');
  // mensagem nova em tempo real
  A1.ws.send(JSON.stringify({ t: 'chat.msg', conv: 'Luly-Stormrage|Bob', msg: { id: 'novo1', time: Date.now(), kind: 'Incoming', text: 'ainda aí?', gm: false, status: '' } }));
  A1.ws.send(JSON.stringify({ t: 'chat.conv', conv: { key: 'Luly-Stormrage|Bob', character: 'Luly-Stormrage', peer: 'Bob', peerFull: 'Bob-Area52', faction: 'Horda', unread: 1, lastTime: Date.now(), lastPreview: 'ainda aí?', hasGM: false } }));
  await page.waitForFunction(() => document.querySelectorAll('.bubble').length === 3); ok('mensagem nova aparece sem recarregar');
  await page.screenshot({ path: '/tmp/ui-chat.png' });

  // contas
  await page.click('[data-tab="accounts"]'); await page.waitForSelector('.acc'); assert.equal(await page.locator('.acc').count(), 4); ok('aba Contas lista as 4 contas do computador selecionado');
  const txt = await page.locator('#accList').textContent();
  assert(txt.includes('Logar o personagem?') && txt.includes('Iniciar login automático?') && txt.includes('💬 ABRIR!') && txt.includes('Luly-Stormrage') && txt.includes('ATIVA')); ok('cards com foco/login/personagem/mensalidade');
  assert((await page.locator('#cntAccounts').textContent()).includes('4 contas')); ok('contadores do cabeçalho');
  await page.click('.pc:has-text("Servidor 2")'); assert((await page.locator('#cntAccounts').textContent()).includes('9 contas')); ok('trocar de computador troca as contas (separado por PC)');
  await page.click('.pc:has-text("Casa")');
  const enabled = await page.locator('#toolbar button:not([disabled])').evaluateAll(l => l.map(b => b.dataset.cmd || b.id));
  assert(enabled.includes('login.all') && enabled.includes('clients.sync') && enabled.includes('macro.cyclestop') && enabled.includes('btnMacApply'));
  assert(!enabled.includes('login.pause') && !enabled.includes('login.stop')); ok('computador livre: botões de ação ativos; Pausar/Parar desativados');
  const ready = async name => { A1.got.length = 0; await sleep(0); return name; };
  const lastCmd = async name => { for (let i = 0; i < 30; i++) { const c = A1.got.find(m => m.t === 'cmd' && m.name === name); if (c) return c; await sleep(50); } return null; };
  await ready(); await page.click('#toolbar button[data-cmd="clients.sync"]');
  const cs = await lastCmd('clients.sync'); assert(cs && cs.by === 'owner'); ok('botão Sincronizar manda o comando ao CurseBox certo');
  A1.ws.send(JSON.stringify({ t: 'cmd.result', reqId: cs.reqId, ok: true })); await sleep(200);
  await ready(); await page.click('#toolbar button[data-cmd="login.all"]');
  const la = await lastCmd('login.all'); assert(la && confirms.some(c => c.includes('Casa'))); ok('ação pesada pede confirmação citando o computador');
  A1.ws.send(JSON.stringify({ t: 'cmd.result', reqId: la.reqId, ok: false, error: 'O CurseBox está ocupado.' })); await sleep(300);
  assert((await page.locator('#toast').textContent()).includes('ocupado')); ok('erro do CurseBox aparece na tela');
  await ready(); await page.locator('.acc').nth(2).locator('.focusbtn').click();
  const act = await lastCmd('acc.act'); assert(act && act.args.login === 'conta2@mail.com'); ok('botão "Logar o personagem?" da conta manda acc.act com o login');
  await ready(); await page.locator('.acc').nth(1).locator('.robot').click();
  const mac = await lastCmd('acc.macro'); assert(mac && mac.args.login === 'conta1@mail.com'); ok('🤖 da conta manda acc.macro');
  await ready(); await page.fill('#macMin', '30'); await page.fill('#macMax', '20'); await page.click('#btnMacApply'); await sleep(300);
  assert(!A1.got.some(m => m.name === 'macro.apply')); ok('intervalo inválido nem sai do navegador');
  await page.fill('#macMax', '40'); await page.click('#btnMacApply'); const ap = await lastCmd('macro.apply'); assert(ap && ap.args.min === 30 && ap.args.max === 40); ok('Aplicar manda mínimo e máximo');
  // computador ocupado: só Pausar/Parar
  A1.ws.send(JSON.stringify({ t: 'state', state: { ...state1, header: { ...state1.header, busy: { on: true, text: 'Fazendo login', cancel: true, pause: true }, pauseText: '⏸ Pausar' } } })); await sleep(300);
  const en2 = await page.locator('#toolbar button:not([disabled])').evaluateAll(l => l.map(b => b.dataset.cmd || b.id));
  assert(en2.includes('login.pause') && en2.includes('login.stop') && !en2.includes('login.all') && !en2.includes('clients.open')); ok('ocupado: só Pausar/Parar ficam ativos');
  A1.ws.send(JSON.stringify({ t: 'state', state: state1 })); await sleep(300);
  await page.screenshot({ path: '/tmp/ui-accounts.png' });

  // offline
  A2.ws.close(); await sleep(400); await page.click('.pc:has-text("Servidor 2")');
  assert((await page.locator('#globalStatus').textContent()).includes('OFFLINE')); ok('computador desconectado aparece OFFLINE');
  await page.click('.pc:has-text("Casa")');

  // admin
  await page.click('#tabAdmin'); await page.waitForSelector('#pcTable table'); assert((await page.locator('#pcTable').textContent()).includes('Servidor 2')); ok('aba Administração lista computadores');
  await page.fill('#uName', 'maria'); await page.fill('#uPass', 'senha-maria-1'); await page.selectOption('#uRole', 'chat'); await page.click('#uAdd');
  await page.waitForFunction(() => document.querySelector('#userTable').textContent.includes('maria')); ok('criar usuário pela interface');
  await page.fill('#pcNewName', 'Notebook'); await page.click('#pcAdd'); await page.waitForSelector('#modalBox code'); assert((await page.locator('#modalBox code').nth(1).textContent()).includes('.')); ok('novo computador mostra o token para colar no CurseBox');
  await page.screenshot({ path: '/tmp/ui-admin.png' });
  assert.equal(errors.length, 0, 'erros no console: ' + errors.join(' | ')); ok('sem erros no console nem violações de CSP');
  assert.equal(dialogs, 0);

  // papel "chat": não vê contas nem administração
  const jar = await jf('POST', '/api/admin/users', { name: 'zeca', password: 'zeca-senha-1', role: 'chat', computers: ['*'] }, T);
  const p2 = await browser.newPage(); await p2.goto(BASE); await p2.fill('#lUser', 'zeca'); await p2.fill('#lPass', 'zeca-senha-1'); await p2.click('#loginForm button'); await p2.waitForSelector('#appView:not(.hidden)');
  assert(await p2.locator('[data-tab="accounts"]').evaluate(e => e.classList.contains('hidden'))); assert(await p2.locator('#tabAdmin').evaluate(e => e.classList.contains('hidden'))); ok('usuário "chat": sem aba Contas e sem Administração');
  await browser.close();
  console.log(`\n${n} verificações de interface OK`);
})().then(() => { srv.kill(); process.exit(0); }).catch(e => { console.error('\nFALHOU:', e.stack || e.message); srv.kill(); process.exit(1); });
