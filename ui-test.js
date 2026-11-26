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
    settings: { prints: { preLogin: 'botao-ok.png', char: '', inGame: '', syncOn: 'ingame.png', syncOff: '', syncChar: '' }, wowExe: 'Wow.exe', wowExeOk: true,
      sounds: ['Desativado', 'Notificação (Padrão)', 'Ping', 'Arquivo personalizado (.wav)'], sound: 'Notificação (Padrão)', customSound: '', volume: 50, flashOn: true,
      errNormal: ['desconectado.png', 'aviso.png'], errCrit: ['banido.png'], cycle: { s1: 60, s2: 30, s3: 60, s4: 1920 } },
    realms: { horde: [{ realm: 'Area 52', count: 1, tip: 'x' }], alliance: [{ realm: 'Stormrage', count: 3, tip: 'y' }], info: '4 reino(s)' },
    accounts: [acc(0), acc(1, { loginScreen: true, status: '[ 🔑 Tela de Login ]', statusColor: '#ffb800' }), acc(2, { charSelect: true }), acc(3, { notif: true, status: '[ 💬 WHISPER ]', statusColor: '#00ffcc' })] };
  const mkConv = (c, peer, text, unread) => ({ key: c + '|' + peer, character: c, peer, peerFull: peer + '-Area52', faction: 'Horda', unread, lastTime: now, lastPreview: text, hasGM: false,
    msgs: [{ id: 'a' + peer, time: now - 5000, kind: 'Incoming', text, gm: false, status: '' }, { id: 'b' + peer, time: now - 3000, kind: 'Outgoing', text: 'resposta', gm: false, status: '✓ entregue' }] });
  const A1 = await mkAgent(pc1, state1, [mkConv('Luly-Stormrage', 'Bob', 'oi <img src=x onerror="window.__xss=1"> tem gold?', 2), mkConv('Luly-Stormrage', 'Ana', 'preço?', 0)]);
  const A2 = await mkAgent(pc2, { ...state1, header: { ...state1.header, accounts: 9, open: 9 } }, [mkConv('Zed-Azralon', 'Carl', 'quanto custa', 1)]);
  A1.ws.onmessage = e => A1.got.push(JSON.parse(e.data));

  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] }); const page = await ctx.newPage();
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
  // botões do chat iguais aos do programa
  const head = await page.locator('#convHead').textContent();
  assert(head.includes('Copiar nick') && head.includes('Focar janela') && head.includes('Buyer status')); ok('cabeçalho da conversa tem Copiar nick, Focar janela e Buyer status');
  await page.click('#convHead button:has-text("Copiar nick")'); assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Bob-Area52'); ok('Copiar nick coloca Nick-Reino na área de transferência');
  await page.locator('.bubble').first().locator('button:has-text("copiar")').click();
  assert((await page.evaluate(() => navigator.clipboard.readText())).includes('tem gold?')); ok('📋 copiar da mensagem copia o texto');
  await page.locator('.conv', { hasText: 'Bob' }).locator('.iconbtn').click(); assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Bob-Area52'); ok('📋 da lista de conversas copia o nick');
  A1.got.length = 0; await page.click('#convHead button:has-text("Buyer status")'); await sleep(300);
  const by = A1.got.find(m => m.t === 'cmd' && m.name === 'chat.buyer'); assert(by && by.args.conv === 'Luly-Stormrage|Bob'); ok('Buyer status manda a consulta ao CurseBox da conversa');
  A1.ws.send(JSON.stringify({ t: 'cmd.result', reqId: by.reqId, ok: true })); await sleep(300);
  A1.got.length = 0; await page.click('#convHead button:has-text("Focar janela")'); await sleep(300);
  const fo = A1.got.find(m => m.t === 'cmd' && m.name === 'chat.focus'); assert(fo); A1.ws.send(JSON.stringify({ t: 'cmd.result', reqId: fo.reqId, ok: true })); ok('Focar janela manda o comando');
  A1.got.length = 0; await page.click('#chatBar button:has-text("Ler todas agora")'); await sleep(300);
  const ra = A1.got.find(m => m.t === 'cmd' && m.name === 'chat.readall'); assert(ra); A1.ws.send(JSON.stringify({ t: 'cmd.result', reqId: ra.reqId, ok: true })); ok('"Ler todas agora" da barra do chat manda o comando');
  assert((await page.locator('#chatBar').textContent()).includes('ON 2')); ok('barra do chat mostra ON/OFF das macros');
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
  assert(enabled.includes('login.all') && enabled.includes('clients.sync') && enabled.includes('btnCycle') && enabled.includes('btnMacApply'));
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
  await ready(); await page.locator('.acc').nth(0).locator('.rowbtn:has-text("▲")').click();
  const up = await lastCmd('acc.up'); assert(up && up.args.login === 'conta0@mail.com'); ok('▲ da linha manda acc.up com o login');
  await ready(); await page.locator('.acc').nth(1).locator('.rowbtn:has-text("✖")').click();
  const cl = await lastCmd('acc.close'); assert(cl && cl.args.login === 'conta1@mail.com' && confirms.some(c => c.includes('conta1@mail.com'))); ok('✖ da linha confirma e manda acc.close');
  await ready(); await page.locator('.acc').nth(2).locator('.rowbtn:has-text("▶")').click();
  const lg = await lastCmd('acc.login'); assert(lg && lg.args.login === 'conta2@mail.com'); ok('▶ da linha manda acc.login');
  // ---- Etapa 3: TODOS os botões do programa no site
  const respond = async (name, okv = true) => { const c = await lastCmd(name); assert(c, 'faltou comando ' + name); A1.ws.send(JSON.stringify({ t: 'cmd.result', reqId: c.reqId, ok: okv, error: okv ? '' : 'recusado' })); await sleep(150); return c; };
  confirms.length = 0; await ready(); await page.click('#toolbar button[data-cmd="clients.closeall"]');
  const ca = await respond('clients.closeall'); assert(ca.by === 'owner' && confirms.some(c => c.includes('FECHAR TODOS') && c.includes('Casa'))); ok('✖ Fechar todos: confirma e manda clients.closeall');
  await ready(); await page.locator('.acc').nth(1).locator('.rowbtn:has-text("🗑")').click();
  const rm = await respond('acc.remove'); assert(rm.args.login === 'conta1@mail.com' && confirms.some(c => c.includes('conta1@mail.com') && c.includes('EXCLUIR'))); ok('🗑 da linha: confirma e manda acc.remove com o login');
  await ready(); await page.click('#toolbar button[data-cmd="acc.clear"]'); await respond('acc.clear'); assert(confirms.some(c => c.includes('EXCLUIR TODAS'))); ok('🗑 Excluir todas: confirma e manda acc.clear');
  await ready(); await page.click('#toolbar button[data-cmd="app.update"]'); await respond('app.update'); assert(confirms.some(c => c.includes('ATUALIZAR'))); ok('⬆ Atualizar: confirma e manda app.update');
  await ready(); await page.click('#btnFlash'); await respond('app.flash'); ok('🔔 Piscar manda app.flash');
  assert((await page.locator('#btnCycle').textContent()).includes('parar')); await ready(); await page.click('#btnCycle'); await respond('macro.cyclestop'); ok('⏱ Ciclo rodando: botão vira "parar" e manda macro.cyclestop');
  A1.ws.send(JSON.stringify({ t: 'state', state: { ...state1, header: { ...state1.header, cycle: '' } } })); await sleep(300);
  assert((await page.locator('#btnCycle').textContent()).includes('iniciar')); await ready(); await page.click('#btnCycle'); await page.waitForSelector('#modalBox input');
  assert.equal(await page.locator('#modalBox input').count(), 4); assert.equal(await page.locator('#modalBox input').nth(1).inputValue(), '0.5');
  await page.locator('#modalBox input').nth(0).fill('abc'); await page.click('#modalBox button:has-text("Iniciar ciclo")'); assert((await page.locator('#modalBox .err').textContent()).includes('Fase 1')); ok('⏱ Ciclo: janela com 4 fases, valores salvos e validação');
  await page.locator('#modalBox input').nth(0).fill('1'); await page.locator('#modalBox input').nth(1).fill('0,5'); await page.locator('#modalBox input').nth(3).fill('32'); await page.click('#modalBox button:has-text("Iniciar ciclo")');
  const cy = await respond('macro.cyclestart'); assert.deepEqual(cy.args, { s1: 60, s2: 30, s3: 60, s4: 1920 }); ok('⏱ Ciclo: minutos viram segundos (aceita vírgula) e manda macro.cyclestart');
  await ready(); await page.click('#btnNewAcc'); await page.waitForSelector('#modalBox input[type=password]');
  await page.click('#modalBox button:has-text("Cadastrar")'); assert((await page.locator('#modalBox .err').textContent()).includes('Preencha')); 
  await page.locator('#modalBox input').nth(0).fill('minhaconta@mail.com'); await page.locator('#modalBox input[type=password]').fill('Senha#123'); await page.click('#modalBox button:has-text("Cadastrar")');
  const na = await respond('acc.add'); assert.deepEqual(na.args, { login: 'minhaconta@mail.com', password: 'Senha#123' }); ok('➕ Nova conta: janela valida e manda login + senha'); await sleep(100);
  assert(!(await page.evaluate(() => document.body.innerText)).includes('Senha#123')); ok('a senha digitada não fica na tela depois de enviada');

  // aba Configurações
  await page.click('#tabSettings'); await page.waitForSelector('#settingsBox .card');
  const stx = await page.locator('#settingsBox').textContent();
  assert(stx.includes('botao-ok.png') && stx.includes('desconectado.png') && stx.includes('banido.png') && stx.includes('Wow.exe ✔') && stx.includes('50%')); ok('Configurações mostra prints, erros, Wow.exe e volume do computador');
  await ready(); const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#settingsBox .frow', { hasText: 'Botão antes do login' }).locator('button').click()]);
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(120, 7)]);
  await fc.setFiles({ name: 'novo.png', mimeType: 'image/png', buffer: PNG });
  const upl = await respond('app.upload'); assert(upl.args.kind === 'preLogin' && Buffer.from(upl.args.data, 'base64').equals(PNG)); ok('📤 Enviar print: o arquivo escolhido chega ao CurseBox (sem caminho do PC)');
  await ready(); const [fc2] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#settingsBox button:has-text("Enviar .wav")').click()]);
  await fc2.setFiles({ name: 'big.wav', mimeType: 'audio/wav', buffer: Buffer.alloc(400 * 1024, 1) }); await sleep(300);
  assert(!A1.got.some(m => m.name === 'app.upload') && (await page.locator('#toast').textContent()).includes('grande demais')); ok('arquivo acima de 300 KB nem sai do navegador');
  const [fc3] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#settingsBox .card', { hasText: 'ERRO CRÍTICO' }).locator('button:has-text("Adicionar")').last().click()]);
  await fc3.setFiles({ name: 'crit.png', mimeType: 'image/png', buffer: PNG }); const ue = await respond('app.upload'); assert(ue.args.kind === 'errCrit'); ok('➕ Adicionar erro crítico envia o print como errCrit');
  await ready(); await page.locator('#settingsBox .frow', { hasText: 'aviso.png' }).locator('button').click(); const er = await respond('app.errremove'); assert.deepEqual(er.args, { kind: 'normal', index: 1 }); ok('🗑 remove o print de erro certo (normal, índice 1)');
  await ready(); await page.selectOption('#settingsBox select', 'Ping'); const so = await respond('app.sound'); assert.deepEqual(so.args, { name: 'Ping' }); ok('lista de sons troca o som');
  await ready(); await page.locator('#settingsBox input[type=range]').fill('80'); const vo = await respond('app.volume'); assert.deepEqual(vo.args, { value: 80 }); ok('barra de volume manda o volume só ao soltar');
  await ready(); await page.click('#settingsBox button:has-text("Testar som")'); await respond('app.testsound'); ok('🔊 Testar som');
  await ready(); await page.click('#settingsBox button:has-text("Salvar caminho")'); assert(!A1.got.some(m => m.name === 'app.wowexe')); 
  await page.fill('#settingsBox input.wide', '"D:\\Jogos\\_retail_\\Wow.exe"'); await page.click('#settingsBox button:has-text("Salvar caminho")'); const we = await respond('app.wowexe'); assert.equal(we.args.path, 'D:\\Jogos\\_retail_\\Wow.exe'); ok('Wow.exe: caminho digitado (sem aspas) é enviado e conferido no PC');
  await ready(); await page.click('#settingsBox button:has-text("Piscar:")'); await respond('app.flash'); ok('Configurações: Piscar ON/OFF');
  await page.screenshot({ path: '/tmp/ui-settings.png', fullPage: true });
  await page.click('[data-tab="accounts"]');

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
  // operador: sem botões de dono, sem envio de arquivos
  await jf('POST', '/api/admin/users', { name: 'otavio', password: 'otavio-senha-1', role: 'operator', computers: ['*'] }, T);
  const p3 = await browser.newPage(); await p3.goto(BASE); await p3.fill('#lUser', 'otavio'); await p3.fill('#lPass', 'otavio-senha-1'); await p3.click('#loginForm button'); await p3.waitForSelector('#appView:not(.hidden)');
  await p3.click('[data-tab="accounts"]'); await p3.waitForSelector('.acc');
  assert(await p3.locator('#toolbar [data-owner]').evaluateAll(l => l.length > 0 && l.every(e => e.classList.contains('hidden'))) && await p3.locator('#btnNewAcc').evaluate(e => e.classList.contains('hidden')));
  assert.equal(await p3.locator('.acc .rowbtn:has-text("🗑")').count(), 0); ok('operador: sem Nova conta, Excluir, Atualizar nem 🗑 por linha');
  await p3.click('#tabSettings'); await p3.waitForSelector('#settingsBox .card');
  assert.equal(await p3.locator('#settingsBox button:has-text("Enviar")').count(), 0); assert.equal(await p3.locator('#settingsBox button:has-text("Salvar caminho")').count(), 0);
  assert(!(await p3.locator('#settingsBox select').isDisabled())); ok('operador: Configurações sem upload nem Wow.exe, mas pode trocar som/volume/testar');
  await browser.close();
  console.log(`\n${n} verificações de interface OK`);
})().then(() => { srv.kill(); process.exit(0); }).catch(e => { console.error('\nFALHOU:', e.stack || e.message); srv.kill(); process.exit(1); });
