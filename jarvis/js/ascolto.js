// Ascolto «da telefonata»: durante la conversazione il microfono resta aperto e Jarvis decide da solo
// quando il Signore ha finito di parlare (una pausa vera, non il primo respiro), poi fa trascrivere
// la frase a Groq (Whisper, gratuito con la stessa chiave del cervello veloce).
// Rispetto al riconoscimento del browser: niente bip e niente buchi tra una sessione e l'altra su Android,
// la pausa la sceglie il Signore, e le parole le capisce meglio.
// Per «Jarvis» in attesa resta il riconoscimento del browser: questo si accende solo dopo.
import { getSettings } from './store.js';

const URL_STT = 'https://api.groq.com/openai/v1/audio/transcriptions';
// stessa apertura del microfono dell'interruzione e della taratura: così il volume tarato vale anche qui
const MIC = { audio: { echoCancellation: { ideal: true }, noiseSuppression: { ideal: true }, autoGainControl: { ideal: false } } };
// Whisper, sul silenzio o sul rumore, a volte «sente» le frasi di chiusura dei video
const FANTASMI = /sottotitoli|amara\.org|qtss|grazie (per|della) (la )?visione|iscriviti|al prossimo video|ciao a tutti e benvenuti|musica\]?$|^\[|^\(|^grazie\.?$|^\.+$/i;

export const PAUSE = { corta: 600, normale: 850, lunga: 1400 };

export class CallEar {
  constructor({ getAudioContext, onSpeechStart, onText, onInfo }) {
    this.getAudioContext = getAudioContext;
    this.onSpeechStart = onSpeechStart || (() => {});
    this.onText = onText || (() => {});
    this.onInfo = onInfo || (() => {});
    this.running = false;
    this.inSpeech = false;
    this.pending = 0;        // trascrizioni in viaggio
    this.brokenUntil = 0;    // dopo un errore di Groq si torna per un po' all'ascolto del browser
    this.session = 0;
    this.level = 0;
  }

  usable() {
    const s = getSettings();
    return s.ascoltoChiamata !== false && !!s.groqKey && Date.now() > this.brokenUntil
      && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && typeof AudioContext !== 'undefined';
  }

  async start() {
    if (this.running) return true;
    this.running = true;
    const my = ++this.session;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(MIC);
    } catch (e) {
      this.running = false;
      this.broken(`microfono: ${e && e.name ? e.name : e}`, 60000);
      return false;
    }
    if (my !== this.session) { stream.getTracks().forEach((t) => t.stop()); return false; }
    const ctx = this.getAudioContext();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1); // ~43 ms a 48 kHz
    const mute = ctx.createGain();
    mute.gain.value = 0;
    src.connect(proc);
    proc.connect(mute);
    mute.connect(ctx.destination); // senza un'uscita Chrome non fa girare il processore (a volume zero)
    Object.assign(this, { stream, src, proc, mute, rate: ctx.sampleRate });

    const frameMs = (2048 / ctx.sampleRate) * 1000;
    const preroll = [];                 // un attimo di audio prima che la voce superi la soglia
    const PRE = Math.ceil(350 / frameMs);
    let chunks = [];
    let floor = null;                   // rumore di fondo della stanza
    let hot = 0;
    let quietMs = 0;
    let voicedMs = 0;
    let speechMs = 0;
    let anySignal = false;
    const t0 = performance.now();

    proc.onaudioprocess = (ev) => {
      if (my !== this.session) return;
      const x = ev.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < x.length; i++) sum += x[i] * x[i];
      const rms = Math.sqrt(sum / x.length);
      if (rms > 0) anySignal = true;
      this.level = rms;
      if (floor === null) floor = Math.max(rms, 0.002);
      const s = getSettings();
      const owner = Number(s.voiceLevel) || 0;
      // la voce del Signore vicino al tablet: sopra il fondo della stanza e, se tarato, vicina al suo volume
      const on = Math.max(floor * 3, 0.01, owner ? owner * 0.3 : 0);
      const off = on * 0.75;
      const copy = new Float32Array(x);

      if (!this.inSpeech) {
        preroll.push(copy);
        if (preroll.length > PRE) preroll.shift();
        if (rms > on && performance.now() - t0 > 100) hot++; else { hot = 0; floor = floor * 0.97 + rms * 0.03; }
        if (hot >= 3) { // ~130 ms di voce: comincia la frase
          this.inSpeech = true;
          chunks = preroll.splice(0);
          quietMs = 0; voicedMs = hot * frameMs; speechMs = chunks.length * frameMs;
          this.onSpeechStart();
        }
        return;
      }
      chunks.push(copy);
      speechMs += frameMs;
      if (rms > off) { quietMs = 0; voicedMs += frameMs; } else quietMs += frameMs;
      const pause = PAUSE[s.pausaAscolto] || PAUSE.normale;
      if (quietMs >= pause || speechMs > 30000) {
        this.inSpeech = false;
        hot = 0;
        const take = chunks; chunks = [];
        if (voicedMs >= 250) this.transcribe(take, this.rate); // un colpo di tosse non è una frase
        else this.onText('', { empty: true });
      }
    };

    // se dopo un secondo dal microfono non arriva niente (occupato da un'altra app) si torna al browser
    setTimeout(() => { if (my === this.session && this.running && !anySignal) { this.broken('il microfono non dà segnale', 120000); this.stop(); this.onInfo('fallback'); } }, 1500);
    return true;
  }

  stop() {
    this.session++;
    this.running = false;
    this.inSpeech = false;
    try { this.proc && (this.proc.onaudioprocess = null); } catch { /* ignore */ }
    try { this.src && this.src.disconnect(); } catch { /* ignore */ }
    try { this.proc && this.proc.disconnect(); } catch { /* ignore */ }
    try { this.mute && this.mute.disconnect(); } catch { /* ignore */ }
    try { this.stream && this.stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    this.src = this.proc = this.mute = this.stream = null;
  }

  broken(why, ms) {
    this.brokenUntil = Date.now() + ms;
    this.onInfo(`ascolto da telefonata in pausa: ${why}`);
  }

  async transcribe(chunks, rate) {
    const key = getSettings().groqKey;
    if (!key) return;
    this.pending++;
    try {
      const wav = toWav(chunks, rate, 16000);
      const fd = new FormData();
      fd.append('file', new Blob([wav], { type: 'audio/wav' }), 'frase.wav');
      fd.append('model', 'whisper-large-v3-turbo');
      fd.append('language', 'it');
      fd.append('temperature', '0');
      fd.append('response_format', 'json');
      // aiuta Whisper con i nomi di casa
      fd.append('prompt', 'Jarvis, Spotify, TV, luce, canale, volume, Telegram, 3B Studio.');
      const ctrl = new AbortController();
      const guard = setTimeout(() => ctrl.abort(), 8000);
      const r = await fetch(URL_STT, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: fd, signal: ctrl.signal });
      clearTimeout(guard);
      if (!r.ok) {
        const pause = r.status === 429 ? 10 * 60000 : r.status === 401 || r.status === 403 ? 60 * 60000 : 60000;
        this.broken(`Groq ha risposto ${r.status}`, pause);
        this.onText('', { failed: true });
        return;
      }
      const j = await r.json();
      const text = String(j.text || '').replace(/\s+/g, ' ').trim();
      if (!text || FANTASMI.test(text)) { this.onText('', { empty: true }); return; }
      this.onText(text, {});
    } catch (e) {
      this.broken(`trascrizione non riuscita (${e && e.name === 'AbortError' ? 'troppo lenta' : e && e.message ? e.message : e})`, 60000);
      this.onText('', { failed: true });
    } finally {
      this.pending--;
    }
  }
}

// PCM a 16 bit, mono, ricampionato a 16 kHz: piccolo e quello che Whisper vuole
function toWav(chunks, inRate, outRate) {
  let n = 0;
  for (const c of chunks) n += c.length;
  const all = new Float32Array(n);
  let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  const ratio = inRate / outRate;
  const len = Math.floor(all.length / ratio);
  const buf = new ArrayBuffer(44 + len * 2);
  const v = new DataView(buf);
  const w = (p, s) => { for (let i = 0; i < s.length; i++) v.setUint8(p + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + len * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, outRate, true); v.setUint32(28, outRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, len * 2, true);
  for (let i = 0; i < len; i++) {
    // media dei campioni del tratto: ricampiona e toglie un po' di fruscio
    const a = Math.floor(i * ratio), b = Math.min(all.length, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let k = a; k < b; k++) s += all[k];
    s = Math.max(-1, Math.min(1, s / Math.max(1, b - a)));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}
