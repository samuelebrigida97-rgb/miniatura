// Il visore olografico 3D (foto e documenti dal Drive), la mail pronta da inviare e i testi da copiare.
// Tutto ciò che arriva da Google o dal cervello si scrive con textContent, mai come HTML.

const $ = (id) => document.getElementById(id);

const HTML = `
<section id="holo" class="holo" hidden>
  <div id="holo-head" class="holo-head"></div>
  <div id="holo-ring" class="holo-ring"></div>
  <div class="holo-bar"><button id="holo-prev" class="small" aria-label="Precedente">◀</button><a id="holo-open" class="small gold" href="https://drive.google.com/" target="_blank" rel="noopener">APRI IN DRIVE</a><button id="holo-next" class="small" aria-label="Successiva">▶</button><button id="holo-close" class="small">CHIUDI</button></div>
</section>
<section id="textcard" class="card3d" hidden>
  <div class="label" id="tc-title"></div>
  <div id="tc-body" class="card-body"></div>
  <div class="card-actions"><button id="tc-copy" class="small gold">COPIA</button><button id="tc-close" class="small">CHIUDI</button></div>
  <div id="tc-msg" class="sub"></div>
</section>
<section id="outbox" class="card3d" hidden>
  <div class="label">MAIL PRONTA · PARTE SOLO SE TOCCHI INVIA</div>
  <div class="ob-row"><span>A</span><b id="ob-to"></b></div>
  <div class="ob-row"><span>OGGETTO</span><b id="ob-subj"></b></div>
  <div id="ob-body" class="card-body"></div>
  <div class="card-actions"><button id="ob-send" class="small gold">INVIA</button><button id="ob-keep" class="small">TIENI IN BOZZA</button></div>
  <div id="ob-msg" class="sub"></div>
</section>`;

const holo = { items: [], cur: 0, r: 0, ang: 0, title: '' };
const outbox = { id: null, busy: false, onSend: null };

export function mountVisore({ onSendMail, burst = () => {} }) {
  const wrap = document.createElement('div');
  wrap.innerHTML = HTML;
  document.querySelector('.hud').append(...wrap.children);
  outbox.onSend = onSendMail;
  holo.burst = burst;

  $('holo-close').addEventListener('click', closeVisore);
  $('holo-next').addEventListener('click', () => go(1));
  $('holo-prev').addEventListener('click', () => go(-1));
  let hx = null;
  $('holo').addEventListener('pointerdown', (e) => { hx = e.clientX; });
  $('holo').addEventListener('pointerup', (e) => {
    if (hx === null) return; const dx = e.clientX - hx; hx = null;
    if (Math.abs(dx) > 60) go(dx < 0 ? 1 : -1);
  });
  // i tocchi sul visore non devono arrivare al resto di Jarvis
  for (const id of ['holo', 'textcard', 'outbox']) $(id).addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('keydown', (e) => {
    if ($('holo').hidden || (e.target && /INPUT|TEXTAREA/.test(e.target.tagName))) return;
    if (e.key === 'Escape') closeVisore(); else if (e.key === 'ArrowRight') go(1); else if (e.key === 'ArrowLeft') go(-1);
  });

  $('tc-close').addEventListener('click', () => { $('textcard').hidden = true; });
  $('tc-copy').addEventListener('click', async () => {
    const t = $('tc-body').textContent;
    try { await navigator.clipboard.writeText(t); $('tc-msg').textContent = 'Copiato.'; } catch {
      const r = document.createRange(); r.selectNodeContents($('tc-body'));
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      $('tc-msg').textContent = 'Testo selezionato: tienilo premuto e scegli Copia.';
    }
  });

  $('ob-keep').addEventListener('click', () => { $('outbox').hidden = true; });
  $('ob-send').addEventListener('click', async () => {
    if (!outbox.id || outbox.busy) return;
    outbox.busy = true; $('ob-send').disabled = true; $('ob-msg').textContent = 'Invio in corso…';
    const msg = await outbox.onSend(outbox.id);
    if (msg.ok) { outbox.id = null; $('outbox').hidden = true; } else { $('ob-send').disabled = !!msg.unsure; $('ob-send').hidden = !!msg.unsure; }
    $('ob-msg').textContent = msg.text;
    outbox.busy = false;
  });
}

// ---------- foto ----------

function b64ToBlob(b64, mime) {
  const s = atob(String(b64).replace(/\s/g, ''));
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return new Blob([u], { type: mime || 'image/jpeg' });
}

async function shrink(blob, max) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  if (bmp.close) bmp.close();
  return c;
}

// Dalla foto intera: una versione per lo schermo e una piccola (base64) che il cervello può guardare.
export async function photoItem({ nome, tipo, base64, url }) {
  const raw = b64ToBlob(base64, tipo);
  const big = await shrink(raw, 1600);
  const small = await shrink(raw, 1024);
  const view = await new Promise((res) => big.toBlob(res, 'image/jpeg', 0.88));
  return {
    kind: 'image', title: nome, viewUrl: url,
    src: URL.createObjectURL(view),
    vision: { mimeType: 'image/jpeg', data: small.toDataURL('image/jpeg', 0.85).split(',')[1] },
  };
}

// ---------- visore ----------

const idx = () => { const n = holo.items.length; return n ? ((holo.cur % n) + n) % n : 0; };

function clear() {
  for (const it of holo.items) if (it && it.src) URL.revokeObjectURL(it.src);
  holo.items = [];
}

export function showVisore(items, title) {
  clear();
  holo.items = items.filter(Boolean).slice(0, 8); holo.cur = 0; holo.title = String(title || 'Visore');
  const ring = $('holo-ring'); ring.textContent = ''; $('holo').hidden = false;
  const n = holo.items.length; const w = ring.clientWidth || 600;
  holo.ang = 360 / Math.max(n, 1);
  holo.r = n > 2 ? Math.round((w / 2) / Math.tan(Math.PI / n) * 1.12) : 0;
  holo.items.forEach((it, i) => {
    const card = document.createElement('div'); card.className = 'holo-card';
    card.style.transform = `rotateY(${i * holo.ang}deg) translateZ(${holo.r}px)`;
    if (it.kind === 'image') { const img = document.createElement('img'); img.alt = it.title; img.src = it.src; card.append(img); }
    else if (it.kind === 'text') { const t = document.createElement('div'); t.className = 'holo-text'; t.textContent = it.text; card.append(t); }
    else { const ic = document.createElement('div'); ic.className = 'holo-icon'; ic.textContent = /^video\//.test(it.mime || '') ? '▶' : '◇'; card.append(ic); }
    const cap = document.createElement('div'); cap.className = 'cap'; cap.textContent = it.title; card.append(cap);
    ring.append(card);
  });
  // entra da lontano ruotando, come un ologramma che si accende
  ring.style.transition = 'none';
  ring.style.transform = `translateZ(${-holo.r - 900}px) rotateY(-70deg)`;
  void ring.offsetWidth;
  ring.style.transition = '';
  render();
  holo.burst(60);
}

function render() {
  const n = holo.items.length; if (!n) return;
  const i = idx(); const it = holo.items[i];
  $('holo-ring').style.transform = `translateZ(${-holo.r}px) rotateY(${-holo.cur * holo.ang}deg)`;
  [...$('holo-ring').children].forEach((c, k) => c.classList.toggle('dim', k !== i));
  $('holo-head').textContent = `${holo.title.toUpperCase()}${n > 1 ? ` · ${i + 1}/${n}` : ''}`;
  $('holo-open').href = /^https:\/\//.test(it.viewUrl || '') ? it.viewUrl : 'https://drive.google.com/';
  $('holo-prev').hidden = $('holo-next').hidden = n < 2;
}

function go(d) { if (!holo.items.length) return; holo.cur += d; render(); holo.burst(15); }

export function closeVisore() { $('holo').hidden = true; clear(); $('holo-ring').textContent = ''; }
export const visoreOpen = () => !$('holo').hidden && holo.items.length > 0;

// La foto in primo piano, per farla guardare al cervello.
export function visoreImage() {
  if (!visoreOpen()) return null;
  const it = holo.items[idx()];
  return it && it.kind === 'image' ? it.vision : null;
}

export function visoreContext() {
  if (!visoreOpen()) return '';
  return `Sullo schermo, nel visore olografico: ${holo.items.map((x) => x.title).join(', ')}; in primo piano: ${holo.items[idx()].title}.${visoreImage() ? ' Quella foto ti è allegata alla domanda del Signore: la vedi tu stesso, non serve riaprirla.' : ''}`;
}

// avanti, indietro e chiudi: subito, senza passare dal cervello
export function visoreCommand(raw) {
  if (!visoreOpen()) return false;
  const t = String(raw).toLowerCase().replace(/[?!.,;:]/g, ' ').replace(/\s+/g, ' ').trim().replace(/\s*jarvis$/, '');
  if (/^(chiudi|chiudila|chiudilo|chiudi tutto|chiudi (la foto|le foto|il visore|il file|il documento)|togli|toglila|basta così|ok chiudi)$/.test(t)) { closeVisore(); return true; }
  if (/^(avanti|prossima|la prossima|successiva|vai avanti|dopo|next|un'altra)$/.test(t)) { go(1); return true; }
  if (/^(indietro|precedente|la precedente|torna indietro)$/.test(t)) { go(-1); return true; }
  return false;
}

// ---------- testi e mail ----------

export function showText(title, body) {
  $('tc-title').textContent = String(title || 'Testo').toUpperCase();
  $('tc-body').textContent = String(body || '');
  $('tc-msg').textContent = '';
  $('textcard').hidden = false;
}

export function showOutbox({ id, to, subject, body }) {
  outbox.id = id || null;
  $('ob-to').textContent = to; $('ob-subj').textContent = subject || '(senza oggetto)'; $('ob-body').textContent = body;
  $('ob-msg').textContent = id ? 'È già salvata tra le bozze di Gmail.' : 'È salvata tra le bozze di Gmail: inviala da lì.';
  $('ob-send').hidden = !id; $('ob-send').disabled = false;
  $('outbox').hidden = false;
}
