// Domotica: Jarvis comanda la casa.
// 1) Home Assistant (come nei video di Andrea Buzzatti): luci (anche Philips Hue), prese, termostati, tapparelle,
//    scene, media. Serve l'indirizzo https di Home Assistant e un "token di accesso a lungo termine".
// 2) Comandi rapidi: una riga "nome = indirizzo" per ogni cosa da attivare con un indirizzo web
//    (webhook di Home Assistant, IFTTT, routine di Alexa via Voice Monkey, Shelly, Tasmota, ecc.).
import { getSettings } from './store.js';

const OBJ = (properties, required) => ({ type: 'OBJECT', properties, ...(required ? { required } : {}) });
const DOMAINS = ['light', 'switch', 'fan', 'cover', 'climate', 'media_player', 'scene', 'script', 'lock', 'vacuum', 'input_boolean', 'humidifier', 'water_heater'];
const NOMI = { light: 'luce', switch: 'presa/interruttore', fan: 'ventilatore', cover: 'tapparella/tenda', climate: 'clima', media_player: 'TV/casse', scene: 'scena', script: 'routine', lock: 'serratura', vacuum: 'robot aspirapolvere', input_boolean: 'interruttore virtuale', humidifier: 'umidificatore', water_heater: 'scaldabagno' };

export function homeReady() {
  const s = getSettings();
  return !!((s.haUrl && s.haToken) || quick().length);
}

export function quick() {
  return String(getSettings().casaComandi || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    .map((l) => { const i = l.indexOf('='); if (i < 0) return null; return { nome: l.slice(0, i).trim(), url: l.slice(i + 1).trim() }; })
    .filter((x) => x && x.nome && /^https:\/\//i.test(x.url));
}

function ha() {
  const s = getSettings();
  if (!s.haUrl || !s.haToken) return null;
  return { base: s.haUrl.replace(/\/+$/, ''), token: s.haToken };
}

async function haFetch(path, body) {
  const h = ha();
  if (!h) throw new Error('Home Assistant non è collegato');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(`${h.base}/api/${path}`, {
      method: body ? 'POST' : 'GET', signal: ctl.signal,
      headers: { Authorization: `Bearer ${h.token}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (r.status === 401) throw new Error('Home Assistant rifiuta il token: va ricreato');
    if (!r.ok) throw new Error(`Home Assistant risponde ${r.status}`);
    return r.json();
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Home Assistant non risponde');
    if (e instanceof TypeError) throw new Error('non raggiungo Home Assistant: controlla l\'indirizzo e che permetta questo sito (cors_allowed_origins)');
    throw e;
  } finally { clearTimeout(t); }
}

let cache = { at: 0, list: [] };
async function devices(force = false) {
  if (!ha()) return [];
  if (!force && Date.now() - cache.at < 20000) return cache.list;
  const states = await haFetch('states');
  const SENS = ['temperature', 'humidity', 'power', 'energy', 'pm25', 'carbon_dioxide'];
  const BIN = ['door', 'window', 'opening', 'garage_door', 'motion', 'occupancy', 'smoke', 'moisture', 'gas'];
  const list = states.filter((s) => {
    const dom = s.entity_id.split('.')[0];
    if (DOMAINS.includes(dom)) return true;
    if (dom === 'sensor') return SENS.includes(s.attributes.device_class) && s.state !== 'unavailable';
    if (dom === 'binary_sensor') return BIN.includes(s.attributes.device_class) && s.state !== 'unavailable';
    return false;
  }).map((s) => ({ id: s.entity_id, nome: s.attributes.friendly_name || s.entity_id, tipo: s.entity_id.split('.')[0], stato: s.state, a: s.attributes }));
  cache = { at: Date.now(), list };
  return list;
}

const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
function score(name, query) {
  const n = norm(name); const q = norm(query);
  if (!q) return 0;
  if (n === q) return 100;
  if (n.includes(q)) return 80;
  const words = q.split(' ').filter((w) => w.length > 2 && !['luce', 'luci', 'della', 'nella', 'del', 'il', 'la', 'le'].includes(w));
  if (!words.length) return 0;
  const hit = words.filter((w) => n.includes(w)).length;
  return (hit / words.length) * 70;
}

const ALLARMI = { smoke: 'fumo', moisture: 'acqua', gas: 'gas' };
function describe(d) {
  if (d.tipo === 'sensor') return `${d.nome}: ${d.stato}${d.a.unit_of_measurement ? ` ${d.a.unit_of_measurement}` : ''}`;
  if (d.tipo === 'binary_sensor') {
    const c = d.a.device_class;
    const on = d.stato === 'on';
    if (['motion', 'occupancy'].includes(c)) return `${d.nome}: ${on ? 'movimento rilevato' : 'nessun movimento'}`;
    if (ALLARMI[c]) return `${d.nome}: ${on ? `ALLARME ${ALLARMI[c]}` : 'tutto a posto'}`;
    return `${d.nome}: ${on ? 'aperta' : 'chiusa'}`;
  }
  const x = [`${d.nome} (${NOMI[d.tipo] || d.tipo}): ${d.stato === 'on' ? 'acceso' : d.stato === 'off' ? 'spento' : d.stato}`];
  if (d.tipo === 'light' && d.stato === 'on' && d.a.brightness) x.push(`luminosità ${Math.round(d.a.brightness / 2.55)}%`);
  if (d.tipo === 'climate') { if (d.a.current_temperature != null) x.push(`ci sono ${d.a.current_temperature} gradi`); if (d.a.temperature != null) x.push(`impostato a ${d.a.temperature}`); }
  if (d.tipo === 'cover' && d.a.current_position != null) x.push(`aperta al ${d.a.current_position}%`);
  return x.join(', ');
}

const TIPI = {
  climate: /riscaldament|caldaia|termosifon|termostat|aria condizionata|condizionator|climatizzator|clima\b/,
  media_player: /\btv\b|televis|casse|stereo|musica in/,
  cover: /tapparell|tend[ae]\b|serrand|persian/,
  vacuum: /aspirapolvere|robot/,
  fan: /ventilator/,
  lock: /serratur|porta blindata/,
};
const COLORI = { rosso: [255, 0, 0], verde: [0, 200, 0], blu: [0, 0, 255], giallo: [255, 200, 0], arancione: [255, 120, 0], viola: [140, 0, 255], rosa: [255, 80, 160], bianco: [255, 255, 255], azzurro: [0, 170, 255], caldo: null, freddo: null };

function serviceFor(d, azione, valore, colore) {
  const dom = d.tipo;
  const a = norm(azione);
  const data = { entity_id: d.id };
  const on = /accend|attiv|apri|avvia|on\b|play|riprend/.test(a);
  const off = /spegn|disattiv|chiud|ferm|off\b|stop|pausa/.test(a);
  if (dom === 'scene') return ['scene', 'turn_on', data];
  if (dom === 'script') return ['script', 'turn_on', data];
  if (dom === 'cover') {
    if (valore != null && !Number.isNaN(Number(valore))) return ['cover', 'set_cover_position', { ...data, position: Math.max(0, Math.min(100, Number(valore))) }];
    return ['cover', off ? 'close_cover' : /ferm|stop/.test(a) ? 'stop_cover' : 'open_cover', data];
  }
  if (dom === 'climate') {
    if (valore != null) return ['climate', 'set_temperature', { ...data, temperature: Number(valore) }];
    return ['climate', off ? 'turn_off' : 'turn_on', data];
  }
  if (dom === 'lock') return ['lock', /apri|sblocc/.test(a) ? 'unlock' : 'lock', data];
  if (dom === 'vacuum') return ['vacuum', off ? 'return_to_base' : 'start', data];
  if (dom === 'media_player') {
    if (valore != null) return ['media_player', 'volume_set', { ...data, volume_level: Math.max(0, Math.min(1, Number(valore) / 100)) }];
    if (/pausa/.test(a)) return ['media_player', 'media_pause', data];
    if (/play|riprend/.test(a)) return ['media_player', 'media_play', data];
    return ['media_player', off ? 'turn_off' : 'turn_on', data];
  }
  if (dom === 'light') {
    if (off) return ['light', 'turn_off', data];
    const extra = {};
    if (valore != null && !Number.isNaN(Number(valore))) extra.brightness_pct = Math.max(1, Math.min(100, Number(valore)));
    const c = norm(colore);
    if (c === 'caldo') extra.color_temp_kelvin = 2700;
    else if (c === 'freddo') extra.color_temp_kelvin = 5500;
    else if (COLORI[c]) extra.rgb_color = COLORI[c];
    if (on || Object.keys(extra).length) return ['light', 'turn_on', { ...data, ...extra }];
    return ['light', 'toggle', data];
  }
  return [dom, off ? 'turn_off' : on ? 'turn_on' : 'toggle', data];
}

export const homeDeclarations = [
  {
    name: 'casa_stato',
    description: 'Stato della casa: luci, prese, clima, tapparelle, scene, TV, e sensori (temperature, umidità, consumi, porte e finestre aperte, movimento, fumo, acqua). Con "cosa" filtra per nome o stanza (es. "soggiorno", "temperature", "finestre").',
    parameters: OBJ({ cosa: { type: 'STRING', description: 'Nome o stanza, opzionale' } }),
  },
  {
    name: 'casa_comando',
    description: 'Comanda un dispositivo o una scena di casa: accendi, spegni, apri, chiudi, attiva, imposta. Usa i nomi come li dice il Signore ("luce del soggiorno", "tutte le luci", "scena cinema"). Per più dispositivi chiamalo più volte, oppure usa cosa="tutte le luci".',
    parameters: OBJ({
      cosa: { type: 'STRING', description: 'Dispositivo, stanza o scena' },
      azione: { type: 'STRING', description: 'accendi, spegni, apri, chiudi, attiva, imposta, pausa' },
      valore: { type: 'NUMBER', description: 'Luminosità o posizione in %, temperatura in gradi, volume in %' },
      colore: { type: 'STRING', description: 'rosso, verde, blu, giallo, arancione, viola, rosa, bianco, azzurro, caldo, freddo' },
    }, ['cosa', 'azione']),
  },
];

export function createHomeHandlers() {
  return {
    casa_stato: async ({ cosa } = {}) => {
      if (!homeReady()) return { errore: 'La casa non è ancora collegata: si collega da ⚙ → Casa (Home Assistant o comandi rapidi).' };
      const out = {};
      if (ha()) {
        let list = await devices(true);
        if (cosa) {
          const n = norm(cosa);
          const cls = (d) => d.a.device_class;
          const CAT = [
            [/temperatur|gradi|caldo|freddo|riscald/, (d) => cls(d) === 'temperature' || d.tipo === 'climate'],
            [/umidit/, (d) => cls(d) === 'humidity'],
            [/finestr|port[ae]|apert|chius/, (d) => d.tipo === 'binary_sensor' && ['door', 'window', 'opening', 'garage_door'].includes(cls(d))],
            [/consum|corrente|watt|energia|luce elettrica/, (d) => ['power', 'energy'].includes(cls(d))],
            [/movimento|qualcuno|presenz/, (d) => ['motion', 'occupancy'].includes(cls(d))],
            [/luc/, (d) => d.tipo === 'light'],
          ];
          const cat = CAT.find(([re]) => re.test(n));
          let pool = cat ? list.filter(cat[1]) : list;
          const room = cat ? n.replace(cat[0], '').replace(/\b(le|i|gli|la|il|di|in|del|della|che|ci sono|com e|quali|sono)\b/g, '').trim() : n;
          if (room) { const sc = pool.map((d) => [score(d.nome, room), d]).filter(([s]) => s >= 40).sort((x, y) => y[0] - x[0]); if (sc.length) pool = sc.map(([, d]) => d); }
          if (pool.length) list = pool;
        }
        out.dispositivi = list.slice(0, 40).map(describe);
      }
      const q = quick();
      if (q.length) out.comandi_rapidi = q.map((x) => x.nome);
      return out;
    },
    casa_comando: async ({ cosa, azione, valore, colore } = {}) => {
      if (!homeReady()) return { errore: 'La casa non è ancora collegata: si collega da ⚙ → Casa (Home Assistant o comandi rapidi).' };
      const testo = `${cosa || ''} ${azione || ''}`;
      // 1) comandi rapidi con il nome che corrisponde
      const q = quick();
      const bestQ = q.map((x) => [Math.max(score(x.nome, testo), score(x.nome, cosa)), x]).sort((a, b) => b[0] - a[0])[0];
      // 2) Home Assistant
      let targets = [];
      if (ha()) {
        const list = (await devices()).filter((d) => DOMAINS.includes(d.tipo));
        const all = /\btutt[ei]\b/.test(norm(cosa));
        if (all) {
          const tipo = /luc/.test(norm(cosa)) ? 'light' : /tappar|tend/.test(norm(cosa)) ? 'cover' : /pres/.test(norm(cosa)) ? 'switch' : 'light';
          const stanza = norm(cosa).replace(/\btutt[ei]\b|\b(le|i|gli)\b|luci|tapparelle|tende|prese/g, '').trim();
          targets = list.filter((d) => d.tipo === tipo && (!stanza || score(d.nome, stanza) >= 40));
        } else {
          const sc = list.map((d) => [score(d.nome, cosa), d]).filter(([s]) => s >= 45).sort((a, b) => b[0] - a[0]);
          if (sc.length) targets = sc.filter(([s]) => s >= sc[0][0] - 5).slice(0, 4).map(([, d]) => d);
          else {
            // per tipo: "riscaldamento" → il termostato, "la tv" → il televisore, se ce n'è uno solo (o uno nella stanza detta)
            const n = norm(cosa);
            const tipo = Object.entries(TIPI).find(([, re]) => re.test(n))?.[0];
            if (tipo) {
              const same = list.filter((d) => d.tipo === tipo);
              const rest = n.replace(TIPI[tipo], '').trim();
              const inRoom = rest ? same.filter((d) => score(d.nome, rest) >= 40) : [];
              targets = inRoom.length ? inRoom : same.length === 1 ? same : [];
            }
          }
        }
      }
      if (!targets.length && bestQ && bestQ[0] >= 45) {
        const u = bestQ[1].url;
        await fetch(u, { method: /\[post\]/i.test(u) ? 'POST' : 'GET', mode: 'no-cors' }).catch(() => { throw new Error('il comando rapido non è partito: niente rete?'); });
        return { fatto: bestQ[1].nome };
      }
      if (!targets.length) {
        const nomi = ha() ? (await devices()).slice(0, 30).map((d) => d.nome) : [];
        return { errore: `non trovo "${cosa}" in casa`, dispositivi_disponibili: [...nomi, ...q.map((x) => x.nome)] };
      }
      const done = [];
      for (const d of targets) {
        const [domain, service, data] = serviceFor(d, azione, valore, colore);
        await haFetch(`services/${domain}/${service}`, data);
        done.push(d.nome);
      }
      cache.at = 0;
      return { fatto: done.join(', '), azione };
    },
  };
}

export async function homeTest() {
  const out = [];
  if (ha()) {
    const cfg = await haFetch('config');
    const list = await devices(true);
    out.push(`Home Assistant «${cfg.location_name || 'Casa'}»: ${list.length} dispositivi (${[...new Set(list.map((d) => NOMI[d.tipo] || d.tipo))].slice(0, 6).join(', ')})`);
  }
  const q = quick();
  if (q.length) out.push(`${q.length} comandi rapidi: ${q.map((x) => x.nome).join(', ')}`);
  return out.join(' · ') || 'Niente da provare: inserisci Home Assistant o almeno un comando rapido.';
}

function phonePrompt() {
  try {
    const s = getSettings();
    return s.telegramToken && s.telegramChatId
      ? ' Telegram è collegato: se il Signore dice «mandamelo su Telegram» o «scrivimelo», usa invia_telegram con il testo completo (l\'ultima risposta, la lista, la ricetta). Non dire mai che non puoi.'
      : ' Telegram non è collegato: se te lo chiede, digli che si collega da ⚙ → Telegram.';
  } catch { return ''; }
}

export function homePrompt() {
  return homePromptBase() + phonePrompt();
}

function homePromptBase() {
  if (!homeReady()) return 'La domotica non è ancora collegata: se il Signore chiede di accendere luci o simili, digli che si collega una volta da ⚙ → Casa (Home Assistant, Philips Hue tramite Home Assistant, o comandi rapidi).';
  return 'La casa è collegata: con casa_comando accendi, spegni, regoli luci, clima, tapparelle, scene e TV; con casa_stato vedi cosa c\'è e com\'è. Fallo direttamente, senza chiedere conferma, poi conferma in mezza frase. Per serrature e porte chiedi sempre conferma prima.';
}

// Pulsanti per lo schermo: comandi rapidi, scene e (se poche) luci. Al tocco: scena/comando si attiva, luce si commuta.
export async function homeKeys() {
  const keys = quick().map((q) => ({ nome: q.nome, cosa: q.nome, azione: 'attiva' }));
  if (ha()) {
    try {
      const list = await devices();
      for (const d of list.filter((x) => x.tipo === 'scene' || x.tipo === 'script').slice(0, 6)) keys.push({ nome: d.nome.replace(/^scena\s+/i, ''), cosa: d.nome, azione: 'attiva' });
      const lights = list.filter((x) => x.tipo === 'light');
      if (lights.length && lights.length <= 6) for (const d of lights) keys.push({ nome: d.nome.replace(/^luce\s+/i, ''), cosa: d.nome, azione: 'commuta', on: d.stato === 'on' });
      else if (lights.length) keys.push({ nome: 'Spegni le luci', cosa: 'tutte le luci', azione: 'spegni' });
    } catch { /* senza rete: solo i comandi rapidi */ }
  }
  return keys.slice(0, 10);
}
