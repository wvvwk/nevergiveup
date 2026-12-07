// Panel admina do życzeń. Uruchom:  node admin.mjs   (albo dwuklik na admin.cmd)
// Opcjonalnie z linii poleceń:      node admin.mjs publikuj "haslo" ["podpowiedz"]
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const F = name => path.join(DIR, name);
const PORT = 4321;
const ITER = 300000;

const b64u = b => Buffer.from(b).toString('base64url');

async function encrypt(text, pw) {
  const { subtle } = globalThis.crypto;
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const base = await subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
  const key = await subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)));
  return b64u(Buffer.concat([salt, iv, ct]));
}

// Odpowiedzi porównujemy bez wielkości liter, polskich znaków i spacji (tak samo robi strona)
const norm = s => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/ł/g, 'l').replace(/[^a-z0-9]/g, '');
const MORSE = { a: '.-', b: '-...', c: '-.-.', d: '-..', e: '.', f: '..-.', g: '--.', h: '....', i: '..', j: '.---', k: '-.-', l: '.-..', m: '--',
  n: '-.', o: '---', p: '.--.', q: '--.-', r: '.-.', s: '...', t: '-', u: '..-', v: '...-', w: '.--', x: '-..-', y: '-.--', z: '--..',
  0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.' };

// Przygotowuje treść do publikacji: usuwa komentarze, zamienia słowa Morse'a na kropki i kreski,
// a każdy <template data-answer> szyfruje jego odpowiedzią (od najbardziej zagnieżdżonego).
async function seal(html) {
  html = html.replace(/<!--[\s\S]*?-->/g, '');
  html = html.replace(/data-word="([^"]*)"/g, (_, w) => `data-morse="${[...norm(w)].map(c => MORSE[c] || '').join(' ')}"`);
  const re = /<template\b([^>]*)>((?:(?!<template\b)[\s\S])*?)<\/template>/;
  let m;
  while ((m = re.exec(html))) {
    const answer = norm((m[1].match(/data-answer="([^"]*)"/) || [])[1]);
    if (!answer) throw new Error('Każdy <template> musi mieć niepustą odpowiedź w data-answer.');
    const hint = (m[1].match(/data-hint="([^"]*)"/) || [])[1];
    const c = await encrypt(m[2].trim(), answer);
    const rep = `<div class="sealed" data-c="${c}"${hint ? ` data-hint="${hint}"` : ''}></div>`;
    html = html.slice(0, m.index) + rep + html.slice(m.index + m[0].length);
  }
  return html.trim();
}

const readOr = async (f, d) => { try { return await fs.readFile(F(f), 'utf8'); } catch { return d; } };
const loadCfg = async () => JSON.parse(await readOr('.admin.json', '{"hint":""}'));
const git = (...a) => execFileSync('git', a, { cwd: DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

async function publish(html, pw, hint) {
  if (!pw || pw.length < 3) throw new Error('Hasło musi mieć co najmniej 3 znaki.');
  await fs.writeFile(F('tresc.html'), html);
  await fs.writeFile(F('.admin.json'), JSON.stringify({ hint }));
  const d = await encrypt(await seal(html), pw);
  await fs.writeFile(F('data.js'), `window.WISHES = ${JSON.stringify({ d, h: hint || '' })};\n`);
  git('add', 'data.js', 'index.html');
  try { git('diff', '--cached', '--quiet'); return 'Brak zmian do opublikowania.'; } catch {}
  git('commit', '-m', 'Aktualizacja życzeń');
  git('push');
  return 'Opublikowano! Strona zaktualizuje się w ciągu 1–2 minut.';
}

// --- tryb CLI ---
if (process.argv[2] === 'publikuj') {
  const html = await fs.readFile(F('tresc.html'), 'utf8');
  console.log(await publish(html, process.argv[3], process.argv[4] ?? (await loadCfg()).hint));
  process.exit(0);
}

// --- serwer panelu ---
const body = req => new Promise(r => { let s = ''; req.on('data', c => s += c); req.on('end', () => r(s ? JSON.parse(s) : {})); });
const send = (res, code, type, data) => { res.writeHead(code, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' }); res.end(data); };

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === '/') return send(res, 200, 'text/html', ADMIN);
    if (req.method === 'GET' && url.pathname === '/api/tresc') {
      return send(res, 200, 'application/json', JSON.stringify({ html: await readOr('tresc.html', ''), hint: (await loadCfg()).hint }));
    }
    if (req.method === 'GET' && url.pathname === '/preview') {
      const html = (await readOr('tresc.html', '')).replace(/<!--[\s\S]*?-->/g, '');
      const inject = `<script>window.PREVIEW_HTML=${JSON.stringify(html).replace(/</g, '\\u003c')};</script>`;
      const page = (await fs.readFile(F('index.html'), 'utf8')).replace('<script src="data.js"></script>', inject);
      return send(res, 200, 'text/html', page);
    }
    if (req.method === 'POST' && url.pathname === '/api/zapisz') {
      const b = await body(req);
      await fs.writeFile(F('tresc.html'), b.html);
      await fs.writeFile(F('.admin.json'), JSON.stringify({ hint: b.hint || '' }));
      return send(res, 200, 'application/json', '{"ok":true}');
    }
    if (req.method === 'POST' && url.pathname === '/api/publikuj') {
      const b = await body(req);
      return send(res, 200, 'application/json', JSON.stringify({ msg: await publish(b.html, b.password, b.hint || '') }));
    }
    send(res, 404, 'text/plain', 'Nie ma');
  } catch (e) {
    send(res, 500, 'application/json', JSON.stringify({ error: (e.stderr || e.message || String(e)).toString() }));
  }
}).listen(PORT, '127.0.0.1', () => {
  const u = `http://localhost:${PORT}`;
  console.log(`Panel admina: ${u}  (Ctrl+C kończy)`);
  if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', u], { detached: true, stdio: 'ignore' });
});

const ADMIN = `<!doctype html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Panel życzeń</title>
<style>
  :root { --bg:#f6f1ea; --card:#fff; --ink:#2a2020; --muted:#7b6e66; --line:#e4dad0; --acc:#9b1c22; --ok:#4d6b2a; }
  @media (prefers-color-scheme: dark) { :root { --bg:#16120f; --card:#211b17; --ink:#efe6dc; --muted:#a8998c; --line:#3a2f27; --acc:#d9464c; --ok:#a8c46c; } }
  * { box-sizing: border-box; } body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.5 system-ui,sans-serif; }
  .wrap { display:grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); gap:16px; padding:16px; height:100vh; }
  @media (max-width: 900px) { .wrap { grid-template-columns: 1fr; height:auto; } iframe { height: 80vh; } }
  .col { display:flex; flex-direction:column; gap:10px; min-height:0; }
  h1 { font-size:18px; margin:0; } .muted { color:var(--muted); font-size:13px; margin:0; }
  textarea { flex:1; min-height:300px; width:100%; font:13px/1.5 Consolas,monospace; color:var(--ink); background:var(--card); border:1px solid var(--line); border-radius:10px; padding:12px; resize:none; }
  .fields { display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px; } @media (max-width:600px){ .fields{grid-template-columns:1fr;} }
  label { font-size:12px; font-weight:600; color:var(--muted); display:block; margin-bottom:3px; }
  input { width:100%; font:inherit; color:var(--ink); background:var(--card); border:1px solid var(--line); border-radius:8px; padding:8px 10px; }
  .btns { display:flex; gap:8px; flex-wrap:wrap; }
  button { font:inherit; font-weight:600; border:1px solid var(--line); background:var(--card); color:var(--ink); border-radius:8px; padding:9px 14px; cursor:pointer; }
  button.main { background:var(--acc); color:#fff; border-color:var(--acc); }
  #status { font-size:14px; min-height:21px; white-space:pre-wrap; } #status.ok { color:var(--ok); } #status.bad { color:var(--acc); }
  iframe { flex:1; width:100%; border:1px solid var(--line); border-radius:10px; background:#fff; }
</style></head><body>
<div class="wrap">
  <div class="col">
    <h1>✉️ Panel życzeń</h1>
    <p class="muted">Edytujesz HTML listu (plik tresc.html). Ctrl+S zapisuje i odświeża podgląd. Treść publikujemy wyłącznie w zaszyfrowanej postaci.</p>
    <textarea id="html" spellcheck="false"></textarea>
    <div class="fields">
      <div><label for="pw">Hasło</label><input id="pw" type="password" autocomplete="new-password"></div>
      <div><label for="pw2">Powtórz hasło</label><input id="pw2" type="password" autocomplete="new-password"></div>
      <div><label for="hint">Podpowiedź (jawna, opcjonalna)</label><input id="hint"></div>
    </div>
    <div class="btns">
      <button id="save">Zapisz i podejrzyj</button>
      <button class="main" id="pub">Zaszyfruj i opublikuj</button>
    </div>
    <div id="status"></div>
  </div>
  <div class="col">
    <p class="muted">Podgląd (tak to zobaczy po wpisaniu hasła)</p>
    <iframe id="prev" src="/preview"></iframe>
  </div>
</div>
<script>
const $ = id => document.getElementById(id);
const st = (t, c) => { $('status').textContent = t; $('status').className = c || ''; };
fetch('/api/tresc').then(r => r.json()).then(j => { $('html').value = j.html; $('hint').value = j.hint || ''; });
async function save() {
  await fetch('/api/zapisz', { method:'POST', body: JSON.stringify({ html: $('html').value, hint: $('hint').value }) });
  $('prev').contentWindow.location.reload(); st('Zapisano szkic (nieopublikowany).');
}
$('save').onclick = save;
addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); } });
$('html').addEventListener('keydown', e => { if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '  '); } });
$('pub').onclick = async () => {
  if (!$('pw').value) return st('Podaj hasło.', 'bad');
  if ($('pw').value !== $('pw2').value) return st('Hasła się różnią.', 'bad');
  st('Szyfruję i wysyłam…');
  const r = await fetch('/api/publikuj', { method:'POST', body: JSON.stringify({ html: $('html').value, hint: $('hint').value, password: $('pw').value }) });
  const j = await r.json();
  j.error ? st('Błąd: ' + j.error, 'bad') : (st(j.msg + '\\nhttps://andr0meda727.github.io/zyczenia/', 'ok'), $('prev').contentWindow.location.reload());
};
</script></body></html>`;
