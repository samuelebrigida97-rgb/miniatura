// Domotica: Jarvis comanda la casa.
// 1) Home Assistant (come nei video di Andrea Buzzatti): luci (anche Philips Hue), prese, termostati, tapparelle,
//    scene, media. Serve l'indirizzo https di Home Assistant e un "token di accesso a lungo termine".
// 2) Comandi rapidi: una riga "nome = indirizzo" per ogni cosa da attivare con un indirizzo web
//    (webhook di Home Assistant, IFTTT, routine di Alexa via Voice Monkey, Shelly, Tasmota, ecc.).
// 3) SwitchBot (pulsante Bot, prese, lampadine, tende, termometri, e con l'Hub i telecomandi a infrarossi come la TV):
//    il servizio di SwitchBot non accetta richieste dalle pagine web, quindi passa dal ponte Google.
import { getSettings, saveSettings } from './store.js';
import { google } from './google.js';

const OBJ = (properties, required) => ({ type: 'OBJECT', properties, ...(required ? { required } : {}) });
const DOMAINS = ['light', 'switch', 'fan', 'cover', 'climate', 'media_player', 'scene', 'script', 'lock', 'vacuum', 'input_boolean', 'humidifier', 'water_heater'];
const NOMI = { light: 'luce', switch: 'presa/interruttore', fan: 'ventilatore', cover: 'tapparella/tenda', climate: 'clima', media_player: 'TV/casse', scene: 'scena', script: 'routine', lock: 'serratura', vacuum: 'robot aspirapolvere', input_boolean: 'interruttore virtuale', humidifier: 'umidificatore', water_heater: 'scaldabagno' };

export function homeReady() {
  const s = getSettings();
  return !!((s.haUrl && s.haToken) || quick().length || sb() || s.botBle || st() || s.tvIp);
}

// ---------- TV Samsung via Wi-Fi (gratis, senza account) ----------
// Jarvis parla con la TV come l'app telecomando del telefono: wss://IP:8002, lo stesso canale.
// La prima volta la TV chiede «Consenti»; poi dà un codice che Jarvis tiene per le volte dopo.
// Limiti: la TV usa un certificato suo (va accettato una volta aprendo https://IP:8002 nel browser),
// non dice se è accesa e, spenta del tutto, non si può accendere dal Wi-Fi.
const TV_NAME = btoa('Jarvis');
let tvSock = null;
export function tvCertUrl() { const ip = getSettings().tvIp; return ip ? `https://${ip}:8002/api/v2/` : ''; }
function tvOpen(firstTime = false) {
  const s = getSettings();
  if (!s.tvIp) return Promise.reject(new Error('manca l\'indirizzo della TV (⚙ → Casa → TV Samsung)'));
  if (tvSock && tvSock.readyState === 1) return Promise.resolve(tvSock);
  return new Promise((resolve, reject) => {
    let ws;
    const url = `wss://${s.tvIp}:8002/api/v2/channels/samsung.remote.control?name=${TV_NAME}${s.tvToken ? `&token=${s.tvToken}` : ''}`;
    try { ws = new WebSocket(url); } catch (e) { reject(e); return; }
    let opened = false;
    const fail = (msg) => { clearTimeout(timer); try { ws.close(); } catch { /* ignore */ } reject(new Error(msg)); };
    const timer = setTimeout(() => fail(opened
      ? 'la TV non ha confermato: guarda se sullo schermo della TV c\'è «Consenti» e premilo col telecomando'
      : 'la TV non risponde. Se Chrome ha chiesto di accedere ai dispositivi della rete locale, premi «Consenti» (icona accanto all\'indirizzo in alto) e riprova; altrimenti forse la TV è spenta del tutto'), firstTime || !s.tvToken ? 40000 : 6000);
    ws.onopen = () => { opened = true; };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.event === 'ms.channel.connect') {
        clearTimeout(timer);
        if (m.data?.token) saveSettings({ tvToken: String(m.data.token) });
        tvSock = ws;
        resolve(ws);
      } else if (m.event === 'ms.channel.unauthorized') fail('sulla TV è stato scelto «Rifiuta»: nella TV vai in Impostazioni → Generale → Gestione dispositivi esterni → Gestione connessione dispositivi, togli Jarvis dai rifiutati e riprova');
      else if (m.event === 'ms.channel.timeOut') fail('nessuno ha premuto «Consenti» sulla TV in tempo: riprova');
    };
    ws.onerror = () => {
      if (opened) return;
      fail(`non riesco a parlare con la TV (${s.tvIp}). Se è accesa, apri una volta ${tvCertUrl()} in questo browser e accetta l'avviso (Avanzate → Procedi), poi riprova`);
    };
    ws.onclose = () => { if (tvSock === ws) tvSock = null; };
  });
}

async function tvKeys(keys, gap = 300) {
  const ws = await tvOpen();
  for (let i = 0; i < keys.length; i++) {
    if (i) await sleep(gap);
    ws.send(JSON.stringify({ method: 'ms.remote.control', params: { Cmd: 'Click', DataOfCmd: keys[i], Option: 'false', TypeOfRemote: 'SendRemoteKey' } }));
  }
}

export async function tvPair() {
  saveSettings({ tvToken: '' });
  tvSock = null;
  await tvOpen(true);
  saveSettings({ tvOn: true });
  return 'TV collegata ✓';
}

function tvDevice() {
  const s = getSettings();
  if (!s.tvIp) return [];
  return [{ id: 'tv-lan', nome: s.tvNome || 'TV', tipo: 'media_player', stato: s.tvOn ? 'on' : 'off', src: 'tvlan', a: {} }];
}

const TV_APPS = { netflix: '3201907018807', youtube: '111299001912', 'prime video': '3201910019365', prime: '3201910019365', amazon: '3201910019365', disney: '3201901017640', spotify: '3201606009684', 'apple tv': '3201807016597', dazn: '3201806016390', raiplay: '3201908019041' };

async function tvlCommand(azione, valore) {
  const a = norm(azione);
  const v = valore == null || valore === '' || Number.isNaN(Number(valore)) ? null : Number(valore);
  const s = getSettings();
  const app = Object.keys(TV_APPS).find((k) => a.includes(k));
  const hdmi = a.match(/hdmi\s*(\d)/);
  if (/spegn|\boff\b/.test(a)) {
    if (!s.tvOn) { try { await tvOpen(); } catch { return { nota: 'la TV risulta già spenta' }; } }
    await tvKeys(['KEY_POWER']);
    tvSock = null;
    saveSettings({ tvOn: false });
    return {};
  }
  if (/accend|\bon\b/.test(a) && !app && !hdmi) {
    if (s.tvOn) { try { await tvOpen(); return { nota: 'mi risulta già accesa (se non lo è, chiedimi di premere il tasto di accensione)' }; } catch { /* era spenta davvero */ } }
    try { await tvKeys(['KEY_POWER']); } catch { throw new Error('la TV è spenta del tutto e dal Wi-Fi non si può accendere: accendila col telecomando; da lì in poi la comando io'); }
    saveSettings({ tvOn: true });
    return {};
  }
  if (/power|accensione/.test(a) && /prem|tasto|power/.test(a)) { await tvKeys(['KEY_POWER']); saveSettings({ tvOn: !s.tvOn }); return {}; }
  let keys = [];
  if (app) {
    const ws = await tvOpen();
    ws.send(JSON.stringify({ method: 'ms.channel.emit', params: { event: 'ed.apps.launch', to: 'host', data: { appId: TV_APPS[app], action_type: app === 'youtube' || app === 'netflix' ? 'DEEP_LINK' : 'NATIVE_LAUNCH' } } }));
    saveSettings({ tvOn: true });
    return {};
  }
  if (hdmi) keys = [`KEY_HDMI${hdmi[1]}`];
  else if (/sorgent|ingress/.test(a)) keys = ['KEY_SOURCE'];
  else if (/digitale|terrestre|\btv\b$/.test(a)) keys = ['KEY_TV'];
  else if (/\bmut|silenzi|zitt/.test(a)) keys = ['KEY_MUTE'];
  else if (/volum|alza|abbass/.test(a) && !/canal/.test(a)) {
    const down = /abbass|diminu|\bgiu\b|meno/.test(a);
    const up = /alza|aument|\bsu\b|piu/.test(a);
    if (!up && !down) {
      // «volume a 30»: la TV non dice a quanto è, quindi scendo a zero e risalgo al numero giusto (circa 10 secondi)
      if (v == null) throw new Error('dimmi a quanto mettere il volume (da 0 a 100), oppure «alza»/«abbassa»');
      const n = Math.max(0, Math.min(100, Math.round(v)));
      // «il volume è a 20»: me lo segno senza premere niente
      if (/allinea|segna|\be a\b|\bsta a\b|adesso|ora e/.test(a) && !/metti|imposta|porta/.test(a)) { saveSettings({ tvVol: n }); return { nota: `segnato: volume a ${n}` }; }
      const known = Number.isFinite(s.tvVol) ? s.tvVol : null;
      if (known != null) {
        // so a quanto era: premo solo la differenza (se l'hai cambiato col telecomando, dimmi «il volume è a …»)
        const d = n - known;
        if (d) await tvKeys(Array(Math.abs(d)).fill(d > 0 ? 'KEY_VOLUP' : 'KEY_VOLDOWN'), 140);
      } else {
        await tvKeys(Array(110).fill('KEY_VOLDOWN'), 60); // la prima volta: giù fino a 0 (qualche scatto perso non conta)
        await sleep(700);
        if (n) await tvKeys(Array(n).fill('KEY_VOLUP'), 140);
      }
      saveSettings({ tvOn: true, tvVol: n });
      return { volume: n };
    }
    const n = v != null && v > 0 && v <= 50 ? Math.round(v) : 3;
    keys = Array(n).fill(down ? 'KEY_VOLDOWN' : 'KEY_VOLUP');
    if (Number.isFinite(s.tvVol)) saveSettings({ tvVol: Math.max(0, Math.min(100, s.tvVol + (down ? -n : n))) });
  } else if (/canal/.test(a)) {
    if (v != null) {
      // prima il digitale terrestre (se era su YouTube o su un HDMI i numeri non cambierebbero canale), poi il numero
      await tvKeys(['KEY_TV']);
      await sleep(1500);
      keys = [...String(Math.round(v))].map((d) => `KEY_${d}`).concat('KEY_ENTER');
    }
    else keys = [/giu|precedent|indietro|meno/.test(a) ? 'KEY_CHDOWN' : 'KEY_CHUP'];
  } else if (/pausa/.test(a)) keys = ['KEY_PAUSE'];
  else if (/play|riprend/.test(a)) keys = ['KEY_PLAY'];
  else if (/home|menu principale/.test(a)) keys = ['KEY_HOME'];
  else if (/indietro|esci/.test(a)) keys = ['KEY_RETURN'];
  else if (/\bok\b|conferma|invio/.test(a)) keys = ['KEY_ENTER'];
  else if (/su$|sopra/.test(a)) keys = ['KEY_UP'];
  else if (/giu$|sotto/.test(a)) keys = ['KEY_DOWN'];
  else if (/sinistra/.test(a)) keys = ['KEY_LEFT'];
  else if (/destra/.test(a)) keys = ['KEY_RIGHT'];
  // Comando non capito: non premo niente (prima premevo «accensione» e la TV si spegneva).
  if (!keys.length) throw new Error(`«${azione}» sulla TV non lo so fare. Posso: accendi, spegni, volume a un numero, alza/abbassa volume, muto, canale, apri un'app, hdmi, home, indietro, ok, pausa, play`);
  await tvKeys(keys, keys[0].startsWith('KEY_VOL') ? 140 : 350);
  saveSettings({ tvOn: true });
  return {};
}

// ---------- Samsung SmartThings (la TV e il resto) ----------
// Collegamento una volta sola: il Signore crea su Samsung un codice temporaneo (24 ore);
// Jarvis lo usa per registrarsi un'«app» SmartThings tutta sua (resta sul dispositivo, mai nel codice pubblico),
// poi Samsung chiede al Signore il consenso e da lì Jarvis rinnova l'accesso da solo.
const ST = 'https://api.smartthings.com';
const ST_SCOPE = 'r:devices:* x:devices:* r:locations:*';
const stRedirect = () => location.origin + location.pathname.replace(/[^/]*$/, '');
function st() { return !!getSettings().stRefresh; }

export async function stSetup(pat) {
  pat = String(pat || '').replace(/[\s"']/g, '');
  if (!pat) throw new Error('incolla prima il codice temporaneo di SmartThings');
  const name = `jarvis-${Math.random().toString(36).slice(2, 10)}`;
  const r = await fetch(`${ST}/v1/apps?signatureType=ST_PADLOCK&requireConfirmation=false`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${pat}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      appName: name, displayName: 'Jarvis', description: 'Assistente vocale Jarvis: comanda TV e casa',
      appType: 'API_ONLY', classifications: ['CONNECTED_SERVICE'], singleInstance: false,
      apiOnly: {},
      oauth: { clientName: 'Jarvis', scope: ST_SCOPE.split(' '), redirectUris: [stRedirect()] },
    }),
  });
  const raw = await r.text().catch(() => '');
  let body = {}; try { body = JSON.parse(raw); } catch { /* non JSON */ }
  // la spiegazione vera di Samsung, senza niente del codice
  const why = [body.error?.code, body.error?.message, ...(body.error?.details || []).map((d) => `${d.target || ''} ${d.message || d.code || ''}`.trim())].filter(Boolean).join(' · ') || raw.slice(0, 200);
  if (r.status === 401) throw new Error('Samsung non accetta il codice: forse è scaduto o incollato male. Creane uno nuovo.');
  if (!r.ok || !body.oauthClientId) throw new Error(`Samsung ha risposto ${r.status}${why ? `: ${why}` : ''}`);
  saveSettings({ stClientId: body.oauthClientId, stClientSecret: body.oauthClientSecret, stAppId: body.app?.appId || '' });
  return stAuthorizeUrl();
}

export function stAuthorizeUrl() {
  const s = getSettings();
  if (!s.stClientId) return '';
  return `${ST}/oauth/authorize?client_id=${encodeURIComponent(s.stClientId)}&response_type=code&redirect_uri=${encodeURIComponent(stRedirect())}&scope=${encodeURIComponent(ST_SCOPE)}&state=jarvis-st`;
}

async function stTokenCall(params) {
  const s = getSettings();
  const r = await fetch(`${ST}/oauth/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${btoa(`${s.stClientId}:${s.stClientSecret}`)}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: s.stClientId, ...params }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body.access_token) {
    const e = new Error(`SmartThings: accesso non rinnovato (${body.error_description || body.error || r.status})`);
    e.auth = r.status === 400 || r.status === 401;
    throw e;
  }
  saveSettings({ stAccess: body.access_token, stRefresh: body.refresh_token || s.stRefresh, stExpires: Date.now() + (Number(body.expires_in) || 86000) * 1000 });
  return body.access_token;
}

// Al ritorno dalla pagina di Samsung: l'indirizzo porta ?code=…&state=jarvis-st
export async function stFinishLogin() {
  const u = new URL(location.href);
  if (u.searchParams.get('state') !== 'jarvis-st') return null;
  const code = u.searchParams.get('code');
  const err = u.searchParams.get('error');
  ['code', 'state', 'error', 'error_description'].forEach((k) => u.searchParams.delete(k));
  history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
  if (err || !code) return `Samsung non ha dato il consenso${err ? ` (${err})` : ''}. Riprova da ⚙ → Casa.`;
  try {
    await stTokenCall({ grant_type: 'authorization_code', code, redirect_uri: stRedirect() });
    stCache.at = 0; cache.at = 0;
    const list = await stDevices(true);
    const tv = list.filter((d) => d.tipo === 'media_player').map((d) => d.nome);
    return `SmartThings collegato ✓${tv.length ? `: vedo ${tv.join(', ')}` : list.length ? `: ${list.length} dispositivi` : ''}.`;
  } catch (e) { return `Non sono riuscito a completare il collegamento: ${e.message}`; }
}

let stRefreshing = null;
async function stToken() {
  const s = getSettings();
  if (s.stAccess && Number(s.stExpires) - Date.now() > 300000) return s.stAccess;
  if (!stRefreshing) stRefreshing = stTokenCall({ grant_type: 'refresh_token', refresh_token: s.stRefresh }).finally(() => { stRefreshing = null; });
  return stRefreshing;
}

async function stFetch(path, body) {
  const go = async () => fetch(`${ST}/v1/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${await stToken()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let r;
  try { r = await go(); } catch { throw new Error('non raggiungo SmartThings: niente rete?'); }
  if (r.status === 401) { saveSettings({ stExpires: 0 }); r = await go(); }
  const out = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error('SmartThings non mi riconosce più: ricollegalo da ⚙ → Casa');
  if (!r.ok) {
    const m = `${out.error?.message || ''} ${JSON.stringify(out.error?.details || '')}`;
    if (/offline|unreachable|not available|non disponibile/i.test(m) || r.status === 409) throw new Error('la TV non risponde, probabilmente è spenta del tutto: per accenderla a distanza, nella TV attiva Impostazioni → Generale → Gestione dispositivi esterni → «Accendi con dispositivo mobile»');
    throw new Error(`SmartThings: ${out.error?.message || r.status}`);
  }
  return out;
}

const caps = (d) => new Set((d.components || []).filter((c) => c.id === 'main').flatMap((c) => (c.capabilities || []).map((x) => x.id)));
function stTipo(d) {
  const c = caps(d);
  const ocf = String(d.ocf?.ocfDeviceType || d.deviceTypeName || '');
  if (c.has('tvChannel') || /tv/i.test(ocf) || (c.has('mediaInputSource') && c.has('audioVolume'))) return 'media_player';
  if (c.has('switchLevel') || c.has('colorControl') || c.has('colorTemperature')) return 'light';
  if (c.has('switch')) return 'switch';
  return null;
}
let stCache = { at: 0, list: [] };
async function stDevices(force = false) {
  if (!force && Date.now() - stCache.at < 20000) return stCache.list.map((d) => ({ ...d }));
  const body = await stFetch('devices');
  const out = [];
  for (const d of body.items || []) {
    const tipo = stTipo(d);
    if (!tipo) continue;
    out.push({ id: d.deviceId, nome: d.label || d.name || 'Dispositivo', tipo, stato: '', src: 'st', caps: [...caps(d)], a: {} });
  }
  await Promise.all(out.slice(0, 10).map(async (d) => {
    try {
      const m = (await stFetch(`devices/${d.id}/status`)).components?.main || {};
      d.stato = m.switch?.switch?.value || '';
      d.a = {
        volume: m.audioVolume?.volume?.value,
        muto: m.audioMute?.mute?.value === 'muted',
        sorgente: m.mediaInputSource?.inputSource?.value || m['samsungvd.mediaInputSource']?.inputSource?.value,
        canale: m.tvChannel?.tvChannel?.value, canaleNome: m.tvChannel?.tvChannelName?.value,
        luminosita: m.switchLevel?.level?.value,
      };
    } catch { /* lo stato è un di più */ }
  }));
  stCache = { at: Date.now(), list: out };
  return out.map((d) => ({ ...d }));
}

function stDescribe(d) {
  const st8 = d.stato === 'on' ? 'accesa' : d.stato === 'off' ? 'spenta' : 'stato sconosciuto';
  if (d.tipo !== 'media_player') return `${d.nome} (${NOMI[d.tipo] || d.tipo}, SmartThings): ${d.stato === 'on' ? 'acceso' : d.stato === 'off' ? 'spento' : '?'}${d.a.luminosita != null && d.stato === 'on' ? `, luminosità ${d.a.luminosita}%` : ''}`;
  const x = [`${d.nome} (TV Samsung): ${st8}`];
  if (d.stato === 'on') {
    if (d.a.volume != null) x.push(`volume ${d.a.volume}${d.a.muto ? ' (muto)' : ''}`);
    if (d.a.sorgente) x.push(`sorgente ${d.a.sorgente}`);
    if (d.a.canaleNome || d.a.canale) x.push(`canale ${d.a.canale || ''} ${d.a.canaleNome || ''}`.trim());
  }
  x.push('comandi (azione): accendi, spegni, «volume» con valore 0-100, «alza volume»/«abbassa volume» (valore = di quanto, di solito 5), muto, togli muto, «canale» con valore = numero, canale su/giù, «apri netflix|youtube|prime video|disney+|spotify|apple tv», «hdmi 1/2/3», «tv» (digitale terrestre), pausa, play');
  return x.join(', ');
}

const ST_APPS = { netflix: '3201907018807', youtube: '111299001912', 'prime video': '3201910019365', prime: '3201910019365', amazon: '3201910019365', disney: '3201901017640', spotify: '3201606009684', 'apple tv': '3201807016597' };

async function stCommand(d, azione, valore) {
  const a = norm(azione);
  const c = new Set(d.caps || []);
  const cmd = (capability, command, args) => ({ component: 'main', capability, command, ...(args ? { arguments: args } : {}) });
  const v = valore == null || valore === '' || Number.isNaN(Number(valore)) ? null : Number(valore);
  let list = [];
  const app = Object.keys(ST_APPS).find((k) => a.includes(k));
  const hdmi = a.match(/hdmi\s*(\d)/);
  if (app && c.has('custom.launchapp')) list = [cmd('custom.launchapp', 'launchApp', [ST_APPS[app]])];
  else if (hdmi || /sorgent|ingress|digitale|terrestre|\btv\b$/.test(a)) {
    const cap = c.has('samsungvd.mediaInputSource') ? 'samsungvd.mediaInputSource' : 'mediaInputSource';
    list = [cmd(cap, 'setInputSource', [hdmi ? `HDMI${hdmi[1]}` : 'digitalTv'])];
  } else if (/\bmut|silenzi|zitt/.test(a)) list = [cmd('audioMute', /togli|riattiv|smut|unmut|leva/.test(a) ? 'unmute' : 'mute')];
  else if (/volum|alza|abbass/.test(a) && !/canal/.test(a)) {
    const up = /alza|aument|\bsu\b|piu|più/.test(a); const down = /abbass|diminu|\bgiu\b|meno/.test(a);
    if ((up || down)) {
      const cur = Number(d.a?.volume);
      const step = v != null && v > 0 && v <= 50 ? v : 5;
      list = Number.isFinite(cur) ? [cmd('audioVolume', 'setVolume', [Math.max(0, Math.min(100, cur + (up ? step : -step)))])] : [cmd('audioVolume', up ? 'volumeUp' : 'volumeDown')];
    } else if (v != null) list = [cmd('audioVolume', 'setVolume', [Math.max(0, Math.min(100, Math.round(v)))])];
    else list = [cmd('audioVolume', 'volumeUp')];
  } else if (/canal/.test(a)) {
    if (v != null) list = [cmd('tvChannel', 'setTvChannel', [String(Math.round(v))])];
    else list = [cmd('tvChannel', /giu|precedent|indietro|meno/.test(a) ? 'channelDown' : 'channelUp')];
  } else if (/pausa|ferma/.test(a) && c.has('mediaPlayback')) list = [cmd('mediaPlayback', 'pause')];
  else if (/play|riprend|riproduc/.test(a) && c.has('mediaPlayback')) list = [cmd('mediaPlayback', 'play')];
  else if (d.tipo === 'light' && v != null && c.has('switchLevel')) list = [cmd('switchLevel', 'setLevel', [Math.max(1, Math.min(100, Math.round(v)))])];
  else {
    const off = /spegn|disattiv|\boff\b/.test(a); const on = /accend|attiv|\bon\b|avvia/.test(a);
    list = [cmd('switch', off ? 'off' : on ? 'on' : d.stato === 'on' ? 'off' : 'on')];
  }
  await stFetch(`devices/${d.id}/commands`, { commands: list });
  stCache.at = 0;
  return {};
}

// ---------- SwitchBot Bot via Bluetooth (senza Hub) ----------
// Chrome (Android, Windows, Mac, ChromeOS) parla col Bot direttamente, se il dispositivo è a pochi metri.
// La prima volta serve un tocco per sceglierlo; poi, dove Chrome lo permette, si ricollega da solo.
const BOT_SVC = 'cba20d00-224d-11e6-9fb8-0002a5d5c51b';
const BOT_TX = 'cba20002-224d-11e6-9fb8-0002a5d5c51b';
const BOT_CMD = { press: [0x57, 0x01, 0x00], on: [0x57, 0x01, 0x01], off: [0x57, 0x01, 0x02] };
let bot = null; // BluetoothDevice
// Il Bot è stato scelto in questa pagina e il browser non sa ricordarlo: una ricarica lo farebbe perdere.
export const botWouldBeLost = () => !!bot && !navigator.bluetooth?.getDevices;
export const bleSupported = () => !!(typeof navigator !== 'undefined' && navigator.bluetooth);

export async function botPair({ all = false } = {}) { // da chiamare dentro un tocco
  if (!bleSupported()) throw new Error('questo browser non ha il Bluetooth per le pagine web: serve Chrome su Android, Windows, Mac o ChromeOS (su iPhone e iPad non si può)');
  // Il Bot spesso non trasmette il nome: si riconosce dal codice del produttore (Woan Technology, 0x0969)
  // e dai «dati di servizio» SwitchBot (0xFD3D sui modelli nuovi, 0x0D00 sui vecchi).
  const filters = [
    { manufacturerData: [{ companyIdentifier: 0x0969 }] },
    { serviceData: [{ service: 0xfd3d }] },
    { serviceData: [{ service: 0x0d00 }] },
    { namePrefix: 'WoHand' },
    { services: [BOT_SVC] },
  ];
  const opts = all ? { acceptAllDevices: true, optionalServices: [BOT_SVC] } : { filters, optionalServices: [BOT_SVC] };
  try {
    bot = await navigator.bluetooth.requestDevice(opts);
  } catch (e) {
    if (all || e.name !== 'TypeError') throw e;
    // Chrome vecchio che non conosce questi filtri: solo nome e servizio
    bot = await navigator.bluetooth.requestDevice({ filters: [{ namePrefix: 'WoHand' }, { services: [BOT_SVC] }], optionalServices: [BOT_SVC] });
  }
  // controllo che sia davvero un Bot SwitchBot: deve avere il suo «servizio» Bluetooth
  const picked = bot;
  try {
    const gatt = picked.gatt.connected ? picked.gatt : await picked.gatt.connect();
    await (await gatt.getPrimaryService(BOT_SVC)).getCharacteristic(BOT_TX);
  } catch (e) {
    bot = null;
    try { picked.gatt.disconnect(); } catch { /* ignore */ }
    const notBot = /NotFound|No Services|not found|No Characteristics/i.test(`${e.name} ${e.message}`);
    throw new Error(notBot
      ? 'questo non è il Bot. Riprova con «Mostra tutto» e scegli un altro numero (prima quelli in cima alla lista).'
      : `non riesco a collegarmi a quel dispositivo (${e.message}). Se è il Bot, avvicinati e chiudi l'app SwitchBot sul telefono; se no, prova un altro numero.`);
  }
  saveSettings({ botBle: true });
  await botSend('press', true);
  saveSettings({ botPos: (botPos() + 1) % (botLevels() + 1) });
  return picked.name || 'Bot';
}

async function botFind() {
  if (bot) return bot;
  if (!bleSupported() || !navigator.bluetooth.getDevices) return null;
  try {
    const list = await navigator.bluetooth.getDevices();
    bot = list.find((d) => /WoHand/i.test(d.name || '')) || list[0] || null;
  } catch { bot = null; }
  return bot;
}

// Aspetta (al massimo 5 secondi) che il Bot si faccia sentire via Bluetooth.
function botHear(dev) {
  return new Promise((resolve) => {
    let done = false;
    const end = () => { if (done) return; done = true; dev.removeEventListener('advertisementreceived', end); resolve(); };
    dev.addEventListener('advertisementreceived', end);
    setTimeout(end, 5000);
    dev.watchAdvertisements().catch(end);
  });
}

const BOT_GAP = 2200; // tra una pressione e l'altra: il braccio del Bot deve tornare indietro
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function botSend(kind, justPaired = false, times = 1) {
  const dev = await botFind();
  if (!dev) throw new Error(navigator.bluetooth?.getDevices ? 'il Bot va ricollegato: tocca una volta il pulsante della luce sullo schermo' : 'il Bot va ricollegato: tocca una volta il pulsante della luce sullo schermo. Per non doverlo più fare, in Chrome attiva chrome://flags/#enable-web-bluetooth-new-permissions-backend');
  // il collegamento si riprova (il Bluetooth a volte perde il primo tentativo); la pressione no,
  // perché un errore dopo l'invio può arrivare anche se il Bot ha già premuto: ripeterla sbaglierebbe il livello
  let ch; let lastErr;
  for (let i = 0; i < 3 && !ch; i++) {
    try {
      const gatt = dev.gatt.connected ? dev.gatt : await dev.gatt.connect();
      ch = await (await gatt.getPrimaryService(BOT_SVC)).getCharacteristic(BOT_TX);
    } catch (e) {
      lastErr = e;
      // un Bot ricordato da Chrome a volte va prima «sentito» via radio, poi si collega
      if (i === 0 && dev.watchAdvertisements && !dev.watchingAdvertisements) await botHear(dev);
      else await sleep(400);
    }
  }
  if (!ch) {
    // se il browser non sa ritrovarlo, il Bot scelto si tiene: al prossimo comando si riprova, senza farlo riscegliere
    if (!justPaired && navigator.bluetooth?.getDevices) bot = null;
    throw new Error(`non raggiungo il Bot via Bluetooth (${lastErr?.message || 'errore'}): il dispositivo con Jarvis deve stare a pochi metri`);
  }
  const data = new Uint8Array(BOT_CMD[kind] || BOT_CMD.press);
  for (let i = 0; i < times; i++) {
    if (i) await sleep(BOT_GAP);
    try {
      if (!dev.gatt.connected) { // tra una pressione e l'altra il Bot può aver chiuso il collegamento
        const gatt = await dev.gatt.connect();
        ch = await (await gatt.getPrimaryService(BOT_SVC)).getCharacteristic(BOT_TX);
      }
      await ch.writeValue(data);
    } catch (e) {
      const err = new Error(`il Bot ha premuto ${i} volte su ${times}, poi si è perso il Bluetooth (${e.message})`);
      err.pressed = i;
      throw err;
    }
  }
  return true;
}

// Tasto a più livelli (es. «click clack» con tre luci: 1ª, 2ª, 3ª pressione, poi spento).
// Il Bot non sa a che livello è la luce: Jarvis tiene il conto da sé (botPos, 0 = spenta).
function botLevels() { return Math.max(1, Math.min(6, Number(getSettings().botFasi) || 1)); }
function botPos() { return Math.max(0, Math.min(botLevels(), Number(getSettings().botPos) || 0)); }

function botTarget(azione, valore) {
  const a = norm(azione || '');
  const n = botLevels();
  const pos = botPos();
  const v = valore == null || valore === '' || Number.isNaN(Number(valore)) ? null : Number(valore);
  if (/allinea|sincron|segna|corregg/.test(a)) return { sync: Math.max(0, Math.min(n, Math.round(v ?? 0))) };
  if (/spegn|disattiv|\boff\b/.test(a)) return 0;
  if (v != null) {
    if (v <= 0) return 0;
    if (v <= n && Number.isInteger(v)) return v;                // «livello 2»
    return Math.max(1, Math.min(n, Math.round((v / 100) * n)));  // percentuale
  }
  if (/massim|tutta|piena|forte|alza|aument|piu|più/.test(a)) return /alza|aument|piu|più/.test(a) && !/massim/.test(a) ? Math.min(n, Math.max(1, pos + 1)) : n;
  if (/minim|abbass|diminu|meno|soffus/.test(a)) return /minim|soffus/.test(a) ? 1 : Math.max(1, pos - 1);
  if (/accend|attiv|\bon\b/.test(a)) return pos > 0 ? pos : 1;
  return (pos + 1) % (n + 1); // «premi», «commuta»: una pressione, come col dito
}

async function botCommand(azione, valore) {
  const s = getSettings();
  if (s.botModo === 'interruttore') {
    const a = norm(azione || '');
    await botSend(/spegn|disattiv|\boff\b/.test(a) ? 'off' : /accend|attiv|\bon\b/.test(a) ? 'on' : 'press');
    return {};
  }
  const n = botLevels();
  const t = botTarget(azione, valore);
  if (t && typeof t === 'object') { saveSettings({ botPos: t.sync }); return { nota: `segnato: ora ${t.sync ? `livello ${t.sync} di ${n}` : 'spenta'} (nessuna pressione)` }; }
  const pos = botPos();
  const presses = n === 1 ? (t === pos && /accend|spegn/.test(norm(azione || '')) ? 0 : 1) : (t - pos + n + 1) % (n + 1);
  if (!presses) return { nota: t ? `era già al livello ${t}` : 'era già spenta' };
  try {
    await botSend('press', false, presses);
  } catch (e) {
    if (e.pressed) saveSettings({ botPos: (pos + e.pressed) % (n + 1) });
    throw e;
  }
  const now = n === 1 ? (pos ? 0 : 1) : t;
  saveSettings({ botPos: now });
  return { pressioni: presses, livello: n === 1 ? (now ? 'accesa' : 'spenta') : now ? `${now} di ${n}` : 'spenta' };
}

function botDevice() {
  const s = getSettings();
  if (!s.botBle) return [];
  return [{ id: 'ble-bot', nome: s.botNome || 'Luce', tipo: 'switch', stato: s.botModo === 'interruttore' ? '' : botPos() ? 'on' : 'off', src: 'ble', a: {} }];
}

// ---------- SwitchBot ----------
function sb() {
  const s = getSettings();
  return s.switchbotToken && s.switchbotSecret ? { token: s.switchbotToken, segreto: s.switchbotSecret } : null;
}
async function sbCall(percorso, corpo) {
  const k = sb();
  if (!k) throw new Error('SwitchBot non è collegato');
  if (!google.ready()) throw new Error('per SwitchBot serve il ponte Google (⚙ → Google)');
  try {
    return await google.call('switchbot', { ...k, percorso, ...(corpo ? { corpo } : {}) }, 15000);
  } catch (e) {
    if (/azione sconosciuta/.test(e.message)) throw new Error('il ponte Google va aggiornato per SwitchBot: ⚙ → Google → Copia il ponte');
    throw e;
  }
}
const IR_TIPI = { TV: 'media_player', IPTV: 'media_player', 'Set Top Box': 'media_player', Streamer: 'media_player', Speaker: 'media_player', Projector: 'media_player', Light: 'light', 'Air Conditioner': 'climate', Fan: 'fan' };
function sbTipo(t) {
  if (t === 'Bot') return 'switch';
  if (/Plug|Relay Switch/.test(t)) return 'switch';
  if (/Bulb|Strip|Ceiling|Light/.test(t)) return 'light';
  if (/Meter|Hub 2|Hub 3|Thermo/.test(t)) return 'sensor';
  if (/Curtain|Roller|Blind/.test(t)) return 'cover';
  if (/Humidifier/.test(t)) return 'humidifier';
  if (/Robot Vacuum/.test(t)) return 'vacuum';
  return '';
}
// l'elenco dei dispositivi SwitchBot cambia di rado: si chiede al massimo ogni 10 minuti
let sbCache = { at: 0, list: [] };
async function sbDevices(force = false) {
  if (!force && Date.now() - sbCache.at < 600000) return sbCache.list.map((d) => ({ ...d }));
  const list = await sbDevicesFetch();
  sbCache = { at: Date.now(), list };
  return list.map((d) => ({ ...d }));
}
async function sbDevicesFetch() {
  const body = await sbCall('devices');
  const out = [];
  for (const d of body.deviceList || []) {
    const tipo = sbTipo(d.deviceType);
    if (!tipo) continue;
    out.push({ id: d.deviceId, nome: d.deviceName || d.deviceType, tipo, stato: '', src: 'sb', sbType: d.deviceType,
      a: tipo === 'sensor' ? { device_class: 'temperature' } : {},
      noCloud: d.enableCloudService === false || !d.hubDeviceId || /^0+$/.test(d.hubDeviceId) });
  }
  for (const r of body.infraredRemoteList || []) {
    out.push({ id: r.deviceId, nome: r.deviceName || r.remoteType, tipo: IR_TIPI[r.remoteType] || 'switch', stato: '', src: 'sb', sbType: `IR ${r.remoteType}`, ir: true, a: {} });
  }
  return out;
}
async function sbStatus(d) {
  if (d.ir || d.noCloud) return d;
  try {
    const st = await sbCall(`devices/${d.id}/status`);
    d.sb = st;
    if (st.power && !(d.sbType === 'Bot' && st.deviceMode !== 'switchMode')) d.stato = st.power; // in modalità pulsante il Bot non sa se la luce è accesa
    if (d.tipo === 'sensor') d.stato = st.temperature != null ? String(st.temperature) : d.stato;
  } catch { /* lo stato è un di più */ }
  return d;
}
function sbDescribe(d) {
  const tipoNome = d.ir ? `${NOMI[d.tipo] || 'telecomando'} a infrarossi` : d.sbType === 'Bot' ? 'pulsante SwitchBot' : NOMI[d.tipo] || d.sbType;
  if (d.noCloud && !d.ir) return `${d.nome} (${tipoNome}): non comandabile da internet, serve l'Hub SwitchBot`;
  if (d.tipo === 'sensor' && d.sb) return `${d.nome}: ${d.sb.temperature} °C${d.sb.humidity != null ? `, umidità ${d.sb.humidity}%` : ''}`;
  if (d.ir) return `${d.nome} (${tipoNome}): lo stato non si può leggere`;
  return `${d.nome} (${tipoNome})${d.stato ? `: ${d.stato === 'on' ? 'acceso' : d.stato === 'off' ? 'spento' : d.stato}` : ''}`;
}
async function sbCommand(d, azione, valore, colore) {
  if (d.noCloud && !d.ir) throw new Error(`${d.nome} si comanda solo da vicino col Bluetooth: per comandarlo da Jarvis serve l'Hub SwitchBot`);
  const a = norm(azione);
  const on = /accend|attiv|apri|avvia|on\b|play|riprend/.test(a);
  const off = /spegn|disattiv|chiud|ferm|off\b|stop|pausa/.test(a);
  const cmd = (command, parameter = 'default') => sbCall(`devices/${d.id}/commands`, { command, parameter, commandType: 'command' });
  if (d.sbType === 'Bot') {
    // il Bot in modalità «pulsante» preme e basta; in modalità «interruttore» sa accendere e spegnere
    const st = d.sb || (await sbStatus(d)).sb || {};
    if (st.deviceMode === 'switchMode' && (on || off)) return cmd(on ? 'turnOn' : 'turnOff');
    return cmd('press');
  }
  if (d.ir && d.tipo === 'media_player') {
    if (valore != null) return cmd(Number(valore) > 0 ? 'volumeAdd' : 'volumeSub');
    if (/volume|alza/.test(a)) return cmd(/abbass|giu|meno/.test(a) ? 'volumeSub' : 'volumeAdd');
    if (/canale/.test(a)) return cmd(/prec|giu|indietro/.test(a) ? 'channelSub' : 'channelAdd');
    if (/muto|silenz/.test(a)) return cmd('setMute');
    return cmd(off ? 'turnOff' : 'turnOn');
  }
  if (d.tipo === 'cover') {
    if (valore != null && !Number.isNaN(Number(valore))) return cmd('setPosition', `0,ff,${100 - Math.max(0, Math.min(100, Number(valore)))}`);
    return cmd(off ? 'turnOff' : 'turnOn');
  }
  if (d.tipo === 'light' && !d.ir) {
    if (off) return cmd('turnOff');
    const c = norm(colore);
    if (valore != null && !Number.isNaN(Number(valore))) await cmd('setBrightness', String(Math.max(1, Math.min(100, Number(valore)))));
    if (c === 'caldo') await cmd('setColorTemperature', '2700');
    else if (c === 'freddo') await cmd('setColorTemperature', '6000');
    else if (COLORI[c]) await cmd('setColor', COLORI[c].join(':'));
    if (on || valore != null || colore) return cmd('turnOn');
    return cmd('toggle');
  }
  if (d.tipo === 'sensor') throw new Error(`${d.nome} è un termometro: si legge, non si comanda`);
  if (d.ir) return cmd(off ? 'turnOff' : 'turnOn'); // i telecomandi a infrarossi non sanno «commutare»
  return cmd(off ? 'turnOff' : on ? 'turnOn' : 'toggle');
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
  if (!ha() && !sb() && !st()) return [...tvDevice(), ...botDevice()];
  if (!force && Date.now() - cache.at < 20000) return cache.list;
  const only = [ha(), sb(), st()].filter(Boolean).length === 1;
  const [haList, sbList, stList] = await Promise.all([
    ha() ? haDevices() : [],
    sb() ? sbDevices().catch((e) => { if (only) throw e; return []; }) : [],
    st() ? stDevices(force).catch((e) => { if (only && !getSettings().botBle) throw e; return []; }) : [],
  ]);
  const list = [...haList, ...sbList, ...stList, ...tvDevice(), ...botDevice()];
  cache = { at: Date.now(), list };
  return list;
}

async function haDevices() {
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
  if (d.src === 'ble') {
    const s = getSettings();
    if (s.botModo === 'interruttore') return `${d.nome} (SwitchBot via Bluetooth, accende e spegne): lo stato non si può leggere`;
    const n = botLevels(); const p = botPos();
    return n > 1
      ? `${d.nome}: tasto a ${n} livelli di luce, secondo il mio conto ora ${p ? `al livello ${p} di ${n}` : 'spenta'}. Per un livello preciso usa casa_comando con valore = numero del livello (1-${n}); «al massimo» = ${n}; spegni = 0. Se il Signore dice che in realtà è a un altro livello (o spenta), chiama casa_comando con azione "allinea" e valore = livello vero (0 = spenta): non preme, corregge il conto.`
      : `${d.nome}: secondo il mio conto ora ${p ? 'accesa' : 'spenta'}. Se il Signore dice che in realtà è al contrario, casa_comando con azione "allinea" e valore 1 (accesa) o 0 (spenta).`;
  }
  if (d.src === 'sb') return sbDescribe(d);
  if (d.src === 'st') return stDescribe(d);
  if (d.src === 'tvlan') return `${d.nome} (TV Samsung via Wi-Fi): secondo il mio conto ${d.stato === 'on' ? 'accesa' : 'spenta'}. Comandi (azione): accendi, spegni, «volume» con valore = livello esatto 0-100 (es. «metti il volume a 30» → azione «volume», valore 30; «il volume della TV è a 20» → azione «volume allinea», valore 20, non preme niente), «alza volume»/«abbassa volume» (valore = quanti scatti, di solito 3), muto, «canale» con valore = numero, canale su/giù, «apri netflix|youtube|prime video|disney+|spotify|dazn|raiplay|apple tv», «hdmi 1/2/3», sorgente, home, indietro, ok, su/giù/sinistra/destra, pausa, play, «premi accensione» (se il conto è sbagliato). Il volume attuale non si può leggere; impostarlo a un numero richiede fino a 20 secondi. Se un comando non riesce, dillo: non dire mai di averlo fatto.`;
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
      valore: { type: 'NUMBER', description: 'Luminosità o posizione in %, temperatura in gradi, volume in %; per una luce a livelli il numero del livello' },
      colore: { type: 'STRING', description: 'rosso, verde, blu, giallo, arancione, viola, rosa, bianco, azzurro, caldo, freddo' },
    }, ['cosa', 'azione']),
  },
];

export function createHomeHandlers() {
  return {
    casa_stato: async ({ cosa } = {}) => {
      if (!homeReady()) return { errore: 'La casa non è ancora collegata: si collega da ⚙ → Casa (SwitchBot, Home Assistant o comandi rapidi).' };
      const out = {};
      if (ha() || sb() || st() || getSettings().botBle || getSettings().tvIp) {
        let list = await devices(true);
        if (cosa) {
          const n = norm(cosa);
          const cls = (d) => d.a.device_class;
          const CAT = [
            [/temperatur|gradi|caldo|freddo|riscald/, (d) => cls(d) === 'temperature' || d.tipo === 'climate'],
            [/umidit/, (d) => cls(d) === 'humidity' || (d.src === 'sb' && d.tipo === 'sensor')],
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
        // per SwitchBot lo stato si chiede a parte: solo per i dispositivi che interessano (al massimo 6)
        const sbAsk = list.filter((d) => d.src === 'sb' && !d.ir && !d.noCloud).slice(0, 6);
        await Promise.all(sbAsk.map(sbStatus));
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
      if (ha() || sb() || st() || getSettings().botBle || getSettings().tvIp) {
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
      // «accendi la luce»: se l'unica luce è quella del Bot, è lei
      if (!targets.length && getSettings().botBle && /luc|lampad|lampadar/.test(norm(cosa)) && !(await devices()).some((d) => d.tipo === 'light' && d.src !== 'ble')) targets = botDevice();
      if (!targets.length && bestQ && bestQ[0] >= 45) {
        const u = bestQ[1].url;
        await fetch(u, { method: /\[post\]/i.test(u) ? 'POST' : 'GET', mode: 'no-cors' }).catch(() => { throw new Error('il comando rapido non è partito: niente rete?'); });
        return { fatto: bestQ[1].nome };
      }
      if (!targets.length) {
        const nomi = ha() || sb() || st() ? (await devices()).slice(0, 30).map((d) => d.nome) : [];
        return { errore: `non trovo "${cosa}" in casa`, dispositivi_disponibili: [...nomi, ...q.map((x) => x.nome)] };
      }
      const done = [];
      let extra = {};
      for (const d of targets) {
        if (d.src === 'ble') extra = await botCommand(azione, valore);
        else if (d.src === 'sb') await sbCommand(d, azione, valore, colore);
        else if (d.src === 'st') extra = { ...extra, ...(await stCommand(d, azione, valore)) };
        else if (d.src === 'tvlan') extra = { ...extra, ...(await tvlCommand(azione, valore)) };
        else {
          const [domain, service, data] = serviceFor(d, azione, valore, colore);
          await haFetch(`services/${domain}/${service}`, data);
        }
        done.push(d.nome);
      }
      if (targets.some((d) => d.src !== 'sb')) cache.at = 0;
      if (targets.some((d) => d.src === 'st')) stCache.at = 0;
      return { fatto: done.join(', '), azione, ...extra };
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
  if (getSettings().botBle) {
    const r = await botCommand('premi');
    out.push(`Bot Bluetooth: premuto ✓${r.livello ? ` (ora ${r.livello})` : ''}`);
  }
  if (sb()) {
    const list = await sbDevices(true);
    cache.at = 0;
    const blocked = list.filter((d) => d.noCloud && !d.ir);
    out.push(`SwitchBot: ${list.length ? list.map((d) => d.nome).join(', ') : 'nessun dispositivo'}${blocked.length ? ` (senza Hub non comandabili da internet: ${blocked.map((d) => d.nome).join(', ')})` : ''}`);
  }
  if (getSettings().tvIp) {
    await tvOpen();
    out.push('TV via Wi-Fi: risponde ✓');
  }
  if (st()) {
    const list = await stDevices(true);
    cache.at = 0;
    out.push(`SmartThings: ${list.length ? list.map((d) => `${d.nome}${d.stato ? ` (${d.stato === 'on' ? 'accesa' : 'spenta'})` : ''}`).join(', ') : 'nessun dispositivo comandabile'}`);
  }
  const q = quick();
  if (q.length) out.push(`${q.length} comandi rapidi: ${q.map((x) => x.nome).join(', ')}`);
  return out.join(' · ') || 'Niente da provare: inserisci SwitchBot, Home Assistant o almeno un comando rapido.';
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
  if (!homeReady()) return 'La domotica non è ancora collegata: se il Signore chiede di accendere luci o simili, digli che si collega una volta da ⚙ → Casa (SwitchBot via Bluetooth o con Hub, Home Assistant o comandi rapidi).';
  return 'La casa è collegata: con casa_comando accendi, spegni, regoli luci, clima, tapparelle, scene e TV; con casa_stato vedi cosa c\'è e com\'è. Fallo direttamente, senza chiedere conferma, poi conferma in mezza frase. Per serrature e porte chiedi sempre conferma prima.';
}

// Pulsanti per lo schermo: comandi rapidi, scene e (se poche) luci. Al tocco: scena/comando si attiva, luce si commuta.
export async function homeKeys() {
  const keys = quick().map((q) => ({ nome: q.nome, cosa: q.nome, azione: 'attiva' }));
  for (const d of botDevice()) keys.unshift({ nome: d.nome, cosa: d.nome, azione: 'commuta', ble: true, on: d.stato === 'on' });
  for (const d of tvDevice()) keys.push({ nome: 'TV', cosa: d.nome, azione: d.stato === 'on' ? 'spegni' : 'accendi', on: d.stato === 'on', tv: true });
  if (ha() || sb() || st()) {
    try {
      const list = (await devices()).filter((x) => (!x.noCloud || x.ir) && x.src !== 'ble');
      for (const d of list.filter((x) => x.src === 'st' && x.tipo === 'media_player').slice(0, 2)) keys.push({ nome: d.nome.length > 14 ? 'TV' : d.nome, cosa: d.nome, azione: 'commuta', on: d.stato === 'on' });
      for (const d of list.filter((x) => x.tipo === 'scene' || x.tipo === 'script').slice(0, 6)) keys.push({ nome: d.nome.replace(/^scena\s+/i, ''), cosa: d.nome, azione: 'attiva' });
      for (const d of list.filter((x) => x.src === 'sb' && ['switch', 'media_player'].includes(x.tipo)).slice(0, 4)) keys.push({ nome: d.nome, cosa: d.nome, azione: 'commuta' });
      const lights = list.filter((x) => x.tipo === 'light');
      if (lights.length && lights.length <= 6) for (const d of lights) keys.push({ nome: d.nome.replace(/^luce\s+/i, ''), cosa: d.nome, azione: 'commuta', on: d.stato === 'on' });
      else if (lights.length) keys.push({ nome: 'Spegni le luci', cosa: 'tutte le luci', azione: 'spegni' });
    } catch { /* senza rete: solo i comandi rapidi */ }
  }
  return keys.slice(0, 10);
}
