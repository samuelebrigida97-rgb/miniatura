// Telegram (come nel progetto del video): Jarvis manda sul telefono del Signore liste, testi, riepiloghi.
// Serve un bot creato con @BotFather (gratis) e la chat del Signore con quel bot.
// Le richieste sono "semplici" (form, niente intestazioni speciali): così il browser non fa controlli che Telegram rifiuta.
import { getSettings, saveSettings } from './store.js';

const OBJ = (properties, required) => ({ type: 'OBJECT', properties, ...(required ? { required } : {}) });

export const telegramReady = () => { const s = getSettings(); return !!(s.telegramToken && s.telegramChatId); };

async function api(method, params = {}) {
  const { telegramToken } = getSettings();
  if (!telegramToken) throw new Error('manca il token del bot');
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) body.set(k, String(v));
  let r;
  try {
    r = await fetch(`https://api.telegram.org/bot${telegramToken}/${method}`, { method: 'POST', body });
  } catch { throw new Error('Telegram non raggiungibile'); }
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(j.description || `Telegram risponde ${r.status}`);
  return j.result;
}

export async function telegramSend(text) {
  const { telegramChatId } = getSettings();
  if (!telegramChatId) throw new Error('manca la chat: scrivi al bot e tocca «Trova la mia chat»');
  const chunks = String(text).match(/[\s\S]{1,3900}/g) || [''];
  for (const c of chunks) await api('sendMessage', { chat_id: telegramChatId, text: c, disable_web_page_preview: 'true' });
}

// Il Signore scrive qualcosa al bot; qui si prende l'ultima chat privata che gli ha scritto.
export async function telegramFindChat() {
  const me = await api('getMe');
  const ups = await api('getUpdates', { limit: 50 });
  const chats = ups.map((u) => u.message?.chat || u.edited_message?.chat).filter((c) => c && c.type === 'private');
  const chat = chats[chats.length - 1];
  if (!chat) throw new Error(`apri Telegram, cerca @${me.username}, tocca Avvia e scrivigli «ciao», poi riprova`);
  saveSettings({ telegramChatId: String(chat.id) });
  await telegramSend('Jarvis collegato ✓ Da ora posso mandarti qui liste, testi e riepiloghi.');
  return { bot: me.username, nome: chat.first_name || '' };
}

// Messaggi in arrivo (lunga attesa: Telegram risponde appena il Signore scrive, o dopo `wait` secondi a vuoto).
export async function telegramPoll(offset, wait = 25) {
  return api('getUpdates', { offset, timeout: wait, allowed_updates: '["message"]' });
}

export async function telegramTyping() {
  const { telegramChatId } = getSettings();
  if (telegramChatId) api('sendChatAction', { chat_id: telegramChatId, action: 'typing' }).catch(() => {});
}

// Avviso anche sul telefono (promemoria, appuntamenti, mail importanti), se il Signore lo vuole.
export function telegramAlert(text) {
  if (!telegramReady() || getSettings().telegramAlerts === false) return;
  telegramSend(`🔔 ${text}`).catch(() => {});
}

export const telegramDeclarations = [
  {
    name: 'invia_telegram',
    description: 'Manda un messaggio sul Telegram del Signore (sul suo telefono): liste, ricette, indirizzi, testi da copiare, riepiloghi. Scrivi il testo completo e ordinato, qui puoi usare elenchi.',
    parameters: OBJ({ testo: { type: 'STRING', description: 'Il messaggio da mandare' } }, ['testo']),
  },
];

export function createTelegramHandlers() {
  return {
    invia_telegram: async ({ testo }) => {
      if (!telegramReady()) return { errore: 'Telegram non è collegato: si collega una volta da ⚙ → Telegram, con un bot creato su @BotFather.' };
      await telegramSend(testo);
      return { inviato: true };
    },
  };
}
