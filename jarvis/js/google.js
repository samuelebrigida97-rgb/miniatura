// Collegamento con Gmail, Calendar e Drive attraverso il "ponte Google" (Apps Script sul conto del Signore).
// L'indirizzo del ponte e il codice segreto restano solo su questo tablet, nelle impostazioni.
import { getSettings, saveSettings } from './store.js';

export class GoogleError extends Error {
  constructor(message, kind = 'errore') { super(message); this.kind = kind; }
}

export function newSecret() {
  const a = new Uint8Array(24);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => (b % 36).toString(36)).join('');
}

export const google = {
  ready() {
    const s = getSettings();
    return !!(s.googleUrl && s.googleSecret);
  },

  // il codice segreto nasce la prima volta e non cambia più, così il ponte resta valido
  secret() {
    let { googleSecret } = getSettings();
    if (!googleSecret) { googleSecret = newSecret(); saveSettings({ googleSecret }); }
    return googleSecret;
  },

  async call(action, params = {}, ms = 30000) {
    const { googleUrl, googleSecret } = getSettings();
    if (!googleUrl || !googleSecret) throw new GoogleError('Google non è ancora collegato: si fa una volta sola da ⚙ → Google.', 'non_collegato');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms);
    let r;
    try {
      // text/plain: così il browser non fa la richiesta preliminare che Apps Script non sa gestire
      r = await fetch(googleUrl, {
        method: 'POST', redirect: 'follow', signal: ctl.signal,
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ s: googleSecret, a: action, p: params }),
      });
    } catch (e) {
      throw new GoogleError(e.name === 'AbortError' ? 'Google non ha risposto in tempo.' : 'Non riesco a raggiungere il ponte Google: controlla internet o l\'indirizzo in ⚙ → Google.', 'rete');
    } finally {
      clearTimeout(timer);
    }
    let j;
    try { j = await r.json(); } catch { throw new GoogleError('Il ponte Google ha risposto in modo strano: forse l\'indirizzo non è quello giusto, o va pubblicato con accesso «Chiunque».', 'risposta'); }
    if (j.errore) throw new GoogleError(j.errore, /segreto/.test(j.errore) ? 'segreto' : 'google');
    return j.dati;
  },
};
