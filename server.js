// Lê a live do TikTok e repassa comentários, curtidas e presentes para o jogo.
// Variáveis: TIKTOK_USER (obrigatória, sem @) e EULER_KEY (opcional).
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { TikTokLiveConnection, WebcastEvent, ControlEvent } from 'tiktok-live-connector';

const USER = (process.env.TIKTOK_USER || '').trim().replace(/^@/, '');
const KEY = (process.env.EULER_KEY || '').trim();
const PORT = process.env.PORT || 3000;
const RETRY = Number(process.env.RETRY_MS) || 60000;
const page = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  .replace('<html lang="pt-BR">', '<html lang="pt-BR" data-srv="1">');

const clients = new Set();
let status = 'Abrindo o servidor...';
const send = (event, data) => { const m = `data: ${JSON.stringify({ event, data })}\n\n`; for (const c of clients) c.write(m); };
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
const ehPreco = v => Number(v) > 0;
const person = d => {
  const u = d.user || {};
  return {
    uniqueId: u.uniqueId || String(u.userId || u.id || ''),
    nickname: u.nickname,
    profilePictureUrl: acha(u, /profilePicture|avatar/i, ehFoto),
  };
};
let avisou = false;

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
  c.on(WebcastEvent.CHAT, d => send('chat', { ...person(d), comment: d.comment || d.content || '' }));
  c.on(WebcastEvent.LIKE, d => send('like', { ...person(d), likeCount: d.likeCount || d.count || 1 }));
  if (WebcastEvent.FOLLOW) c.on(WebcastEvent.FOLLOW, d => send('follow', person(d)));
  if (WebcastEvent.SHARE) c.on(WebcastEvent.SHARE, d => send('share', person(d)));
  c.on(WebcastEvent.GIFT, d => {
    const g = d.giftDetails || d.gift || {};
    if (!avisou) { avisou = true; const p = person(d); console.log('primeiro presente:', g.giftName || g.name, '| moedas:', acha(g, /^diamond_?count$/i, ehPreco) ?? 'não achei', '| foto:', p.profilePictureUrl ? 'ok' : 'não achei'); }
    send('gift', {
      ...person(d), giftId: String(d.giftId || ''), groupId: String(d.groupId || ''),
      giftName: g.giftName || g.name || 'presente', giftType: g.giftType ?? g.type,
      diamondCount: Number(acha(g, /^diamond_?count$/i, ehPreco) || 0) || 1, repeatCount: d.repeatCount || 1, repeatEnd: !!d.repeatEnd,
    });
  });
  c.on(ControlEvent.ERROR, e => console.error('erro:', e?.info || e?.message || e));
  c.on(ControlEvent.DISCONNECTED, () => {
    if (live !== c) return;
    live = null; say('A live caiu ou terminou. Vou tentar de novo.'); later(RETRY / 4);
  });
  try {
    await c.connect();
    live = c; say(`Conectado à live de @${USER}`);
  } catch (e) {
    console.error(e?.message || e);
    say(/offline|online/i.test(`${e?.name} ${e?.message}`)
      ? 'A live ainda não começou. Tento de novo em 1 minuto.'
      : 'Não consegui ler a live. Tento de novo em 1 minuto.');
    later(RETRY);
  } finally { busy = false; }
}

http.createServer((req, res) => {
  const path = req.url.split('?')[0];
  if (path === '/') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }).end(page);
  if (path === '/ping') return res.writeHead(204).end();
  if (path === '/eventos') {
    if (clients.size >= 20) return res.writeHead(503).end();
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' });
    clients.add(res);
    res.write(`data: ${JSON.stringify({ event: 'status', data: { text: status } })}\n\n`);
    req.on('close', () => clients.delete(res));
    if (!live && !busy) start();
    return;
  }
  res.writeHead(404).end();
}).listen(PORT, () => console.log('Jogo aberto na porta', PORT));
setInterval(() => { for (const c of clients) c.write(': oi\n\n'); }, 20000);
process.on('unhandledRejection', e => console.error('erro:', e?.message || e));
