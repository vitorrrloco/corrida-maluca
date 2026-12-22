// Lê a live do TikTok e repassa comentários, curtidas e presentes para o jogo.
// Variáveis: TIKTOK_USER (obrigatória, sem @) e EULER_KEY (opcional).
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { TikTokLiveConnection, WebcastEvent, ControlEvent } from 'tiktok-live-connector';

const USER = (process.env.TIKTOK_USER || '').trim().replace(/^@/, '');
const KEY = (process.env.EULER_KEY || '').trim();
const PORT = process.env.PORT || 3000;
const RETRY = Number(process.env.RETRY_MS) || 60000;
const abre = f => {
  try { return readFileSync(new URL('./' + f, import.meta.url), 'utf8').replace('<html lang="pt-BR">', '<html lang="pt-BR" data-srv="1">'); }
  catch { return `Falta o arquivo ${f} no GitHub`; }
};
const paginas = { '/': abre('index.html'), '/limpeza': abre('limpeza.html'), '/cravos': abre('cravos.html') };

const clients = new Set();
let status = 'Abrindo o servidor...';
// Diagnóstico em /estado: só contagens, nomes de campos e erros, nada de dados pessoais.
const diag = { desde: new Date().toISOString(), eventos: {}, campos: {}, erros: [] };
const erro = (onde, e) => {
  const t = `${new Date().toISOString().slice(11, 19)} ${onde}: ${e?.name || ''} ${e?.info || e?.message || e}`.slice(0, 300);
  console.error(t); diag.erros.push(t); if (diag.erros.length > 15) diag.erros.shift();
};
const json = o => JSON.stringify(o, (k, x) => typeof x === 'bigint' ? String(x) : x); // números gigantes derrubam o JSON comum
const send = (event, data) => { const m = `data: ${json({ event, data })}\n\n`; for (const c of clients) c.write(m); };
const say = t => { status = t; console.log(t); send('status', { text: t }); };

// Os nomes dos campos mudam entre versões, então procuro em vez de confiar em um caminho só.
function acha(o, chave, ok, fundo = 4) {
  if (!o || typeof o !== 'object' || fundo < 0) return undefined;
  for (const [k, v] of Object.entries(o)) if (chave.test(k)) {
    if (ok(v)) return v;
    const d = primeira(v, ok); if (d !== undefined) return d;
  }
  for (const v of Object.values(o)) { const d = acha(v, chave, ok, fundo - 1); if (d !== undefined) return d; }
}
function primeira(v, ok, fundo = 3) {
  if (ok(v)) return v;
  if (v && typeof v === 'object' && fundo > 0) for (const x of Object.values(v)) { const d = primeira(x, ok, fundo - 1); if (d !== undefined) return d; }
}
const ehFoto = v => typeof v === 'string' && v.startsWith('https://');
const ehPreco = v => /^(number|string|bigint)$/.test(typeof v) && Number(v) > 0;
const person = d => {
  const u = d.user || {};
  return {
    uniqueId: u.uniqueId || String(u.userId || u.id || ''),
    nickname: u.nickname,
    profilePictureUrl: acha(u, /profilePicture|avatar/i, ehFoto),
  };
};
let avisou = false;

// Lista de presentes da conta, com nome, preço e a imagem que o próprio TikTok fornece.
let listaPresentes = [], buscouEm = 0;
async function buscaPresentes(c) {
  if (listaPresentes.length || Date.now() - buscouEm < 300000) return;
  buscouEm = Date.now();
  try {
    const r = await c.fetchAvailableGifts();
    const l = Array.isArray(r) ? r : Object.values(r || {}).find(Array.isArray) || Object.values(r?.data || {}).find(Array.isArray) || [];
    listaPresentes = l.map(g => ({ nome: String(g.name || g.giftName || ''), moedas: Number(g.diamond_count ?? g.diamondCount ?? 0), img: acha(g, /^(image|icon|giftImage)$/i, ehFoto) }))
      .filter(g => g.nome && g.moedas > 0 && g.moedas <= 1000 && g.img);
    diag.presentes = listaPresentes.map(g => `${g.nome} (${g.moedas})`);
    if (listaPresentes.length) send('presentes', listaPresentes);
    else erro('presentes', `lista vazia; campos: ${Object.keys(l[0] || r || {}).slice(0, 25)}`);
  } catch (e) { erro('presentes', e); }
}

let live = null, timer = null, busy = false;
const later = ms => { clearTimeout(timer); timer = setTimeout(start, ms); };

async function start() {
  clearTimeout(timer);
  if (busy || live) return;
  if (!USER) return say('Falta preencher TIKTOK_USER no servidor');
  if (!clients.size) return; // só conecta com o jogo aberto, para poupar o limite grátis
  busy = true;
  say(`Procurando a live de @${USER}...`);
  const c = new TikTokLiveConnection(USER, { processInitialData: false, ...(KEY && { signApiKey: KEY }) });
  // um evento com formato inesperado vira erro anotado, sem derrubar o servidor
  const ouvir = (nome, tipo, f) => tipo && c.on(tipo, d => {
    diag.eventos[nome] = (diag.eventos[nome] || 0) + 1;
    diag.campos[nome] ??= { evento: Object.keys(d || {}), usuario: Object.keys(d?.user || {}) };
    try { f(d); } catch (e) { erro(nome, e); }
  });
  ouvir('chat', WebcastEvent.CHAT, d => send('chat', { ...person(d), comment: d.comment || d.content || '' }));
  ouvir('like', WebcastEvent.LIKE, d => send('like', { ...person(d), likeCount: Number(d.likeCount || d.count || 1) }));
  ouvir('follow', WebcastEvent.FOLLOW, d => send('follow', person(d)));
  ouvir('share', WebcastEvent.SHARE, d => send('share', person(d)));
  ouvir('gift', WebcastEvent.GIFT, d => {
    const g = d.giftDetails || d.gift || {};
    if (!avisou) { avisou = true; const p = person(d); console.log('primeiro presente:', g.giftName || g.name, '| moedas:', acha(g, /^diamond_?count$/i, ehPreco) ?? 'não achei', '| foto:', p.profilePictureUrl ? 'ok' : 'não achei'); }
    send('gift', {
      ...person(d), giftId: String(d.giftId || ''), groupId: String(d.groupId || ''),
      giftName: g.giftName || g.name || 'presente', giftType: Number(g.giftType ?? g.type ?? 0),
      diamondCount: Number(acha(g, /^diamond_?count$/i, ehPreco) || 0) || 1, repeatCount: Number(d.repeatCount || 1), repeatEnd: !!d.repeatEnd, giftImg: acha(g, /^(image|icon|giftImage)$/i, ehFoto),
    });
  });
  c.on(ControlEvent.ERROR, e => erro('conexão', e));
  c.on(ControlEvent.DISCONNECTED, () => {
    if (live !== c) return;
    live = null; say('A live caiu ou terminou. Vou tentar de novo.'); later(RETRY / 4);
  });
  buscaPresentes(c);
  try {
    await c.connect();
    live = c; say(`Conectado à live de @${USER}`); buscaPresentes(c);
  } catch (e) {
    erro('ao conectar', e);
    say(/offline|online/i.test(`${e?.name} ${e?.message}`)
      ? 'A live ainda não começou. Tento de novo em 1 minuto.'
      : 'Não consegui ler a live. Tento de novo em 1 minuto.');
    later(RETRY);
  } finally { busy = false; }
}

http.createServer((req, res) => {
  const path = req.url.split('?')[0];
  if (paginas[path]) return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }).end(paginas[path]);
  if (path === '/estado') return res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(json({ status, telasAbertas: clients.size, ...diag }));
  if (path === '/ping') return res.writeHead(204).end();
  if (path === '/eventos') {
    if (clients.size >= 20) return res.writeHead(503).end();
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' });
    clients.add(res);
    res.write(`data: ${JSON.stringify({ event: 'status', data: { text: status } })}\n\n`);
    if (listaPresentes.length) res.write(`data: ${json({ event: 'presentes', data: listaPresentes })}\n\n`);
    req.on('close', () => clients.delete(res));
    if (!live && !busy) start();
    return;
  }
  res.writeHead(404).end();
}).listen(PORT, () => console.log('Jogo aberto na porta', PORT));
setInterval(() => { for (const c of clients) c.write(': oi\n\n'); }, 20000);
process.on('unhandledRejection', e => erro('promessa', e));
process.on('uncaughtException', e => erro('geral', e));
