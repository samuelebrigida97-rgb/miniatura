// Voce naturale: la sintesi vocale di Gemini in diretta (streaming). L'audio arriva a pezzi da 24 kHz
// e comincia a suonare dopo circa mezzo secondo, mentre il resto della frase è ancora in arrivo.
// Se Gemini è lento, pieno o senza rete, chi chiama torna alla voce del dispositivo: Jarvis non resta mai muto.
import { store, getSettings } from './store.js';

const MODELS = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview'];
const RATE = 24000;
const FIRST_MS = 2500; // se il primo suono non arriva entro questo tempo, si usa la voce del dispositivo
export const NATURAL_VOICES = [
  ['Charon', 'Charon — maschile, calma e profonda (consigliata)'],
  ['Orus', 'Orus — maschile, decisa'],
  ['Iapetus', 'Iapetus — maschile, limpida'],
  ['Algenib', 'Algenib — maschile, roca'],
  ['Fenrir', 'Fenrir — maschile, vivace'],
  ['Kore', 'Kore — femminile, sicura'],
  ['Aoede', 'Aoede — femminile, leggera'],
];

// Solo il testo, senza istruzioni di stile: con le istruzioni il modello rischia di leggerle ad alta voce
// (provato: 5 secondi di audio con il testo semplice, 20-34 con le istruzioni).
const STYLE = '';

let ctx = null;
const live = new Set(); // tutti i pezzi di audio in coda: per zittire Jarvis all'istante
function audio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC({ sampleRate: RATE });
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

// Da chiamare dentro un tocco: iPhone e iPad accendono l'audio solo così.
export function unlockNatural() {
  const c = audio();
  if (!c) return;
  try {
    const b = c.createBuffer(1, 1, RATE);
    const s = c.createBufferSource();
    s.buffer = b; s.connect(c.destination); s.start();
  } catch { /* ignore */ }
}

const down = () => store.get('ttsDown', {});
function pause(model, ms) { const d = down(); d[model] = Date.now() + ms; store.set('ttsDown', d); }

export function naturalReady() {
  const s = getSettings();
  if (!s.naturalVoice || !s.geminiKey || !(window.AudioContext || window.webkitAudioContext)) return false;
  const d = down();
  return MODELS.some((m) => !(d[m] > Date.now()));
}

// Le frasi brevi e ricorrenti ("Fatto.", "A dopo, Signore.") si tengono in memoria: zero attesa e zero richieste.
const memo = new Map();

function b64ToPcm(b64) {
  const bin = atob(b64);
  const n = bin.length >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
    if (v >= 32768) v -= 65536;
    out[i] = v / 32768;
  }
  return out;
}

// Prepara una frase: comincia SUBITO a scaricare l'audio (anche mentre ne suona un'altra).
// Restituisce un oggetto da passare a play(); cancel() lo ferma.
export function prepare(text) {
  const job = { text, chunks: [], done: false, error: null, listeners: new Set(), ctl: null, cancelled: false };
  const emit = () => { for (const f of job.listeners) f(); };
  const cached = memo.get(text);
  if (cached) { job.chunks.push(...cached); job.done = true; return job; }
  (async () => {
    const d = down();
    const { geminiKey, naturalVoiceName } = getSettings();
    for (const model of MODELS) {
      if (d[model] > Date.now() || job.cancelled) continue;
      job.ctl = new AbortController();
      const timer = setTimeout(() => job.ctl.abort('lento'), FIRST_MS);
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
          method: 'POST', signal: job.ctl.signal,
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
          body: JSON.stringify({
            contents: [{ parts: [{ text: STYLE + text }] }],
            generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: naturalVoiceName || 'Charon' } } } },
          }),
        });
        if (!res.ok) {
          clearTimeout(timer);
          const t = await res.text().catch(() => '');
          if (res.status === 429) pause(model, /per day|PerDay|daily/i.test(t) ? 6 * 3600e3 : 90e3);
          else if (res.status === 404 || res.status === 400) pause(model, 24 * 3600e3);
          else pause(model, 60e3);
          continue;
        }
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        let got = false;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
            if (!line.startsWith('data:')) continue;
            let j; try { j = JSON.parse(line.slice(5)); } catch { continue; }
            for (const p of j.candidates?.[0]?.content?.parts || []) {
              if (p.inlineData?.data) {
                if (!got) { got = true; clearTimeout(timer); }
                job.chunks.push(b64ToPcm(p.inlineData.data));
                emit();
              }
            }
          }
        }
        clearTimeout(timer);
        if (!got) { pause(model, 60e3); continue; }
        job.done = true;
        if (text.length <= 40) { memo.set(text, job.chunks.slice()); if (memo.size > 60) memo.delete(memo.keys().next().value); }
        emit();
        return;
      } catch (e) {
        clearTimeout(timer);
        if (job.cancelled) break;
        if (job.chunks.length) { job.done = true; emit(); return; } // a metà: si suona quello che c'è
        pause(model, 45e3);
      }
    }
    job.error = job.error || new Error('voce naturale non disponibile');
    job.done = true;
    emit();
  })();
  return job;
}

export function cancelJob(job) {
  if (!job) return;
  job.cancelled = true;
  try { job.ctl?.abort(); } catch { /* ignore */ }
}

// Suona una frase preparata. Si risolve quando ha finito di parlare.
// Se l'audio non arriva, rifiuta subito: chi chiama userà la voce del dispositivo.
export async function play(job, opts = {}) {
  const c = audio();
  if (!c) throw new Error('niente audio');
  if (c.state !== 'running') {
    // il browser non ha ancora dato il permesso di suonare (serve un tocco): meglio la voce del dispositivo che il silenzio
    try { await Promise.race([c.resume(), new Promise((r) => setTimeout(r, 250))]); } catch { /* ignore */ }
    if (c.state !== 'running') { cancelJob(job); throw new Error('audio sospeso'); }
  }
  return playOn(c, job, opts);
}

function playOn(c, job, { isCurrent = () => true, onStart } = {}) {
  return new Promise((resolve, reject) => {
    let next = 0; // quanti pezzi sono già in coda
    let at = 0;   // quando finisce l'ultimo pezzo in coda
    let started = false;
    const sources = [];
    let endTimer = null;
    const stopAll = () => { for (const s of sources) { try { s.stop(); } catch { /* ignore */ } } };
    const check = () => {
      if (!isCurrent()) { stopAll(); job.listeners.delete(check); clearTimeout(endTimer); cancelJob(job); resolve(); return; }
      while (next < job.chunks.length) {
        const data = job.chunks[next++];
        const b = c.createBuffer(1, data.length, RATE);
        b.getChannelData(0).set(data);
        const s = c.createBufferSource();
        s.buffer = b;
        s.connect(c.destination);
        const now = c.currentTime;
        if (!started) { started = true; at = now + 0.05; onStart?.(); }
        if (at < now) at = now + 0.02; // la rete è rimasta indietro: si riprende senza scatti
        s.start(at);
        at += b.duration;
        sources.push(s);
        live.add(s);
        s.onended = () => live.delete(s);
      }
      if (job.done) {
        job.listeners.delete(check);
        if (!started) { reject(job.error || new Error('voce vuota')); return; }
        clearTimeout(endTimer);
        const wait = Math.max(0, (at - c.currentTime) * 1000) + 60;
        endTimer = setTimeout(() => { if (!isCurrent()) stopAll(); resolve(); }, wait);
      }
    };
    job.listeners.add(check);
    // controllo periodico: serve per accorgersi subito di un'interruzione (il Signore parla sopra)
    const poll = setInterval(() => { if (!isCurrent()) { clearInterval(poll); check(); } }, 120);
    const origResolve = resolve;
    resolve = (v) => { clearInterval(poll); origResolve(v); };
    const origReject = reject;
    reject = (e) => { clearInterval(poll); origReject(e); };
    check();
  });
}

export function stopNatural() {
  for (const s of live) { try { s.stop(); } catch { /* ignore */ } }
  live.clear();
}
