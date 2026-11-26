# CurseBox Online

Site + servidor que ligam vários CurseBox (um por computador) a uma página web.

- **Chat global**: os whispers de todos os computadores online aparecem juntos; dá para responder pelo site.
- **Contas e Macros**: cada computador tem o seu painel (contas, macros, reinos), separado dos outros.
- **Administração** (só o dono): cria computadores/tokens e usuários.

## Como funciona (segurança)

```
CurseBox (seu PC)  ──wss──▶  servidor (Node)  ◀──https/wss──  navegador das pessoas
      saída apenas            relay + chat                    login com usuário e senha
```

- O CurseBox só faz conexão **de saída**. O servidor não consegue abrir nada no PC.
- O site recebe só: estado das contas (login, status, macro, reino…) e o chat. **Senhas do WoW nunca saem do PC.**
- Do site para o PC só passam comandos de uma **lista fixa** (ver "Comandos remotos"). Qualquer outra coisa é recusada, tanto no servidor quanto no CurseBox.
- Papéis: `chat` (só o chat global), `operator` (chat + contas dos computadores liberados), `owner` (tudo + Administração).
- Cada usuário tem a lista de computadores que pode ver.
- Senhas guardadas com scrypt; sessões de 12 h; bloqueio após 5 tentativas erradas; log de auditoria.

## Testar no seu PC

Precisa do Node 18+ (https://nodejs.org).

```
cd CurseBox-Online
node server.js
```

Abra http://localhost:3000. No primeiro acesso o terminal mostra o usuário `dono` e uma senha gerada.
No CurseBox use o endereço `ws://localhost:3000/ws` (ws:// só é aceito para localhost).

`node test.js` roda as 40 verificações automáticas do servidor.

## Publicar com 1 arquivo (Render Blueprint)

Esta pasta já tem o `render.yaml`. Depois de enviar a pasta para um repositório no GitHub: Render → **New → Blueprint** → escolha o repositório → preencha **OWNER_PASS** (senha do dono) e **COMPUTERS** (ex.: `Casa=um-segredo-longo-123`, 16+ caracteres) → **Apply**. Pronto: o endereço aparece no painel.
O token do CurseBox é `ID.segredo`: o ID aparece na aba Administração (coluna ID, ex.: `s543aabf`) e o segredo é o que você escreveu em COMPUTERS. Para outras hospedagens com Docker, use o `Dockerfile`.

## Publicar de graça (passo a passo manual, exemplo: Render)

1. Crie um repositório privado no GitHub e envie o conteúdo desta pasta (sem a pasta `data`).
2. No Render: **New → Web Service**, escolha o repositório.
   - Runtime: Node · Build command: vazio (ou `npm install`) · Start command: `node server.js`
   - Plano: Free · Health check path: `/healthz`
3. Em **Environment**, crie as variáveis:

| Variável | Para quê |
|---|---|
| `OWNER_USER` | seu usuário de dono (ex.: `claudio`) |
| `OWNER_PASS` | senha do dono (mínimo 8 caracteres). Sempre vale a da variável |
| `SESSION_SECRET` | texto aleatório longo (assina as sessões) |
| `COMPUTERS` | computadores fixos, `Nome=segredo,Outro=segredo` (segredo com 16+ caracteres, sem vírgula) |

4. Gere o token de cada computador fixo: `node token-fixo.js "PC Casa" "segredo-bem-longo-123"`
   e coloque a linha `PC Casa=segredo-bem-longo-123` em `COMPUTERS`.
5. No CurseBox: botão **🌐 Online** → endereço `wss://SEU-APP.onrender.com/ws`, cole o token, marque "Conectar" e **Salvar e conectar**.
6. Abra `https://SEU-APP.onrender.com`, entre como dono e crie os usuários na aba **Administração**.

### Limites da hospedagem gratuita (importante)

- **Dorme** quando fica ~15 min sem tráfego. Enquanto algum CurseBox estiver conectado ele manda sinal a cada 25 s e o serviço tende a ficar acordado; com todos os PCs desligados ele dorme e leva cerca de 1 min para acordar.
- **O disco é apagado** a cada reinício/deploy. Por isso: dono e computadores fixos vêm das variáveis de ambiente; o histórico do chat é **reenviado pelos CurseBox** quando reconectam (os PCs são a fonte da verdade). Usuários criados pelo site e tokens criados pelo site somem num reinício — para algo permanente, use `COMPUTERS` e/ou um disco pago (`DATA_DIR` apontando para ele).
- Condições do plano gratuito mudam: confira o painel da hospedagem.

## Comandos remotos (Etapa 2)

Só `operator` e `owner` (o papel `chat` não vê nem consegue mandar). Cada comando vale para o computador selecionado.

| Botão no site | Comando | Observação |
|---|---|---|
| ▶ Logar contas | `login.all` | confirma antes; só se o CurseBox estiver livre |
| 👤 Logar todas | `login.enterall` | idem |
| ⏸ Pausar / ⏹ Parar | `login.pause` / `login.stop` | só ativos quando há tarefa em andamento |
| 🚀 Abrir clients, Reload | `clients.open` / `clients.reload` | confirma antes |
| 🔄 Sincronizar | `clients.sync` | |
| ▶ Ligar / ⏹ Desligar | `macro.on` / `macro.off` | ligar confirma antes |
| Aplicar (mín/máx) | `macro.apply` | 1 a 3600 s, máximo maior que o mínimo |
| ⏱ Ciclo: iniciar / parar | `macro.cyclestart` / `macro.cyclestop` | iniciar abre uma janela com as 4 fases (em minutos, aceita decimais) |
| 🧹 Limpar notif. | `notif.clear` | |
| 🤖 da conta | `acc.macro` | liga/desliga a macro daquela conta |
| ▶ da linha | `acc.login` | login só daquela conta (confirma antes) |
| ▲ ▼ da linha | `acc.up` / `acc.down` | muda a ordem da conta na lista |
| ✖ da linha | `acc.close` | fecha o client daquela conta (confirma antes) |
| número mín/máx da linha | `acc.interval` | intervalo da macro só daquela conta |
| 👤 Buyer status | `chat.buyer` | faz o /who do comprador; a resposta aparece na conversa (todos os papéis) |
| 🔄 Ler todas agora | `chat.readall` | lê os whispers pendentes de todas as janelas (todos os papéis) |
| 🔍 Focar janela | `chat.focus` | traz a janela do WoW para a frente NO PC (operador/dono) |
| Enviar trazendo a janela | `chat.focusmode` | liga/desliga a opção do CurseBox (operador/dono) |
| 📋 Copiar nick / copiar mensagem | — | só no navegador, não passa pelo CurseBox |
| botão de foco da conta | `acc.act` | "Logar o personagem?" / "Iniciar login automático?" / apaga o aviso |

## Comandos da Etapa 3 (CurseBox 1.5.0): todos os botões

Operador e dono:

| Botão no site | Comando | Observação |
|---|---|---|
| ✖ Fechar todos | `clients.closeall` | confirmação no site (substitui as 2 caixas do programa) |
| 🔔 Piscar ON/OFF | `app.flash` | |
| 🔊 Testar som / lista de sons / volume | `app.testsound` / `app.sound` / `app.volume` | aba ⚙️ Configurações |

Só o **dono**:

| Botão no site | Comando | Observação |
|---|---|---|
| ➕ Nova conta | `acc.add` | login + senha; a senha passa pelo servidor só para chegar ao PC (nunca é guardada nem vai para o log). Use só com HTTPS |
| 🗑 da linha / 🗑 Excluir todas | `acc.remove` / `acc.clear` | confirmação no site |
| ⬆ Atualizar | `app.update` | compila e reinicia o CurseBox (precisa ter clicado em Atualizar uma vez no próprio programa, para ele conhecer a pasta do código) |
| 📤 Enviar print / erro / .wav | `app.upload` | PNG/JPG/WAV de até 300 KB, conferidos pelo conteúdo; ficam na pasta `remote-files` do CurseBox |
| 🗑 print de erro | `app.errremove` | |
| Wow.exe | `app.wowexe` | caminho digitado; o CurseBox confere se existe e se é Wow*.exe |

**Diferenças em relação ao programa** (de propósito, para o site nunca enxergar o seu PC): onde o programa abre uma janela "escolher arquivo", o site **envia** o arquivo escolhido no seu navegador (ou você digita o caminho do Wow.exe); o botão "🌐 Online" só existe no programa (é ele que liga o CurseBox ao site).

Enquanto o CurseBox está ocupado (login, sincronização…), o site mostra "ocupado" e só deixa Pausar/Parar. Todo comando fica registrado no `audit.log` (usuário, computador, comando, conta).

## Estado

- Etapa 1 (pronta): conexão, chat global com resposta, contas ao vivo, administração.
- Etapa 2 (pronta): comandos remotos acima.
- Etapa 3 (pronta, 1.5.0): todos os botões do programa, incluindo a aba ⚙️ Configurações.

## Arquivos

- `server.js` — servidor (HTTP + WebSocket próprio, sem dependências)
- `public/` — o site (HTML/CSS/JS puro)
- `token-fixo.js` — gera o token de um computador fixo
- `test.js` / `ui-test.js` — testes (o segundo precisa do Playwright)
