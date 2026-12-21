// Piccolo wrapper attorno a localStorage: tutto ciò che Jarvis ricorda vive sul tablet.
const PREFIX = 'jarvis.';

export const store = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(PREFIX + key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(value));
    } catch { /* storage pieno o bloccato: pazienza */ }
  },
  remove(key) {
    try { localStorage.removeItem(PREFIX + key); } catch { /* ignore */ }
  },
};

export const DEFAULT_SETTINGS = {
  geminiKey: '',
  geminiModel: '',          // vuoto = scelta automatica
  voiceName: '',
  naturalVoice: true,       // voce naturale di Gemini (in diretta); se non va, si usa quella del dispositivo
  naturalVoiceName: 'Charon',
  rate: 1.05,
  pitch: 0.95,
  place: '',                // città scritta a mano; vuoto = posizione automatica (GPS)
  wakeWords: '',            // parole di attivazione in più, separate da virgola
  voiceLevel: 0,            // volume della voce del Signore, misurato con la taratura (0 = non tarato)
  roomLevel: 0,             // rumore di fondo misurato nella stessa occasione
  strictWake: false,        // "c'è gente": risponde solo alle frasi che contengono «Jarvis»
  bargeIn: '',              // interruzione a voce: alta | media | bassa | off; vuoto = scelta automatica
  spotifyClientId: '',
  groqKey: '',              // chiave di Groq: il cervello veloce (gratis); Gemini resta di riserva
  stClientId: '', stClientSecret: '', stAppId: '', stAccess: '', stRefresh: '', stExpires: 0, // SmartThings (solo su questo dispositivo)
  tvIp: '', tvNome: 'TV', tvToken: '', tvOn: false, tvVol: null, // TV Samsung via Wi-Fi
  botBle: false,            // Bot SwitchBot comandato via Bluetooth (senza Hub)
  botNome: 'Luce',
  botModo: 'pulsante',      // pulsante (preme) oppure interruttore (accende/spegne)
  botFasi: 1,               // livelli di luce del tasto (click clack a 3 luci = 3)
  botPos: 0,                // a che livello è secondo il conto di Jarvis (0 = spenta)
  switchbotToken: '',       // SwitchBot: token e segreto dall'app (Profilo → Preferenze → Opzioni sviluppatore)
  switchbotSecret: '',
  haUrl: '',                // domotica: indirizzo https di Home Assistant
  haToken: '',              // token di accesso a lungo termine di Home Assistant
  casaComandi: '',          // comandi rapidi: una riga "nome = https://..." per ciascuno
  telegramToken: '',        // bot di Telegram creato con @BotFather
  telegramChatId: '',
  mailAlerts: true,
  telegramListen: true,     // risponde ai messaggi scritti al bot (da fuori casa)
  telegramAlerts: true,     // promemoria, appuntamenti e mail importanti anche sul telefono
  morningBrief: true,       // buongiorno automatico alla prima chiamata della mattina
  ascoltoTelefonata: false, // ascolto «da telefonata» con Groq durante la conversazione (prova)
  pausaAscolto: 'normale',
  convIdleSec: 25,          // secondi di silenzio dopo i quali torna ad aspettare «Jarvis»         // annuncia a voce le mail nuove (di giorno)
  googleUrl: '',            // indirizzo del ponte Google (Apps Script) per Gmail, Calendar e Drive
  googleSecret: '',         // codice segreto condiviso con il ponte
};

export function getSettings() {
  return { ...DEFAULT_SETTINGS, ...store.get('settings', {}) };
}

export function saveSettings(patch) {
  store.set('settings', { ...getSettings(), ...patch });
}
