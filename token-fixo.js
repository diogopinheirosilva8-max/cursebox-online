// Gera o token de um computador "fixo" (definido na variável COMPUTERS do servidor).
// Uso:  node token-fixo.js "Nome do PC" "segredo-com-16-ou-mais-caracteres"
// Cole o resultado no CurseBox (botão 🌐 Online). O mesmo "Nome=segredo" vai em COMPUTERS no servidor.
const crypto = require('crypto');
const [name, secret] = process.argv.slice(2);
if (!name || !secret || secret.length < 16) {
  console.error('Uso: node token-fixo.js "Nome do PC" "segredo-com-16-ou-mais-caracteres"');
  process.exit(1);
}
const id = 's' + crypto.createHash('sha256').update(name).digest('hex').slice(0, 7);
console.log('Token:                  ' + id + '.' + secret);
console.log('Linha para COMPUTERS:   ' + name + '=' + secret);
