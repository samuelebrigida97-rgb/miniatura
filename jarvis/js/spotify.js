// Controllo completo di Spotify tramite Web API (login PKCE, nessun server necessario).
// Richiede: Spotify Premium + un'app gratuita creata su developer.spotify.com (Client ID).
import { store, getSettings } from './store.js';

const AUTH = 'https://accounts.spotify.com/authorize';
const TOKEN = 'https://accounts.spotify.com/api/token';
const API = 'https://api.spotify.com/v1';
const SCOPES = 'user-read-playback-state user-modify-playback-state user-read-currently-playing';

// L'indirizzo a cui Spotify deve rimandare: sempre lo stesso, con la barra finale,
// comunque sia stata aperta la pagina. Deve essere IDENTICO a quello salvato nella dashboard di Spotify.
export function redirectUri() {
  let path = location.pathname.replace(/index\.html$/, '');
  if (!path.endsWith('/')) path += '/';
  return location.origin + path;
}

// Un Client ID di Spotify è fatto di 32 caratteri tra cifre e lettere a-f.
// Dal testo incollato si estrae solo quello: spazi, a capo o scritte attorno farebbero rifiutare tutto.
export function cleanClientId(raw) {
  const m = String(raw || '').match(/[0-9a-f]{32}/i);
  return m ? m[0].toLowerCase() : '';
}

export function clientIdProblem(raw) {
  const t = String(raw || '').trim();
  if (!t) return 'Manca il Client ID di Spotify.';
  if (cleanClientId(t)) return '';
  if (/^AIza|^AQ\./.test(t)) return 'Quello incollato è la chiave di Gemini, non il Client ID di Spotify.';
  if (/^https?:/i.test(t)) return 'Quello incollato è un indirizzo web, non il Client ID di Spotify.';
  return `Il Client ID incollato non ha il formato giusto: deve essere di 32 caratteri tra cifre e lettere dalla a alla f (questo ne ha ${t.replace(/\s/g, '').length}). Copialo di nuovo dalla pagina Settings della tua app su developer.spotify.com.`;
}

function b64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const spotify = {
  isConnected() {
    return !!store.get('spotifyToken', null);
  },

  async connect() {
    const problem = clientIdProblem(getSettings().spotifyClientId);
    if (problem) throw new Error(problem);
    const spotifyClientId = cleanClientId(getSettings().spotifyClientId);
    store.remove('spotifyLastError');
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    store.set('spotifyVerifier', verifier);
    const params = new URLSearchParams({
      client_id: spotifyClientId,
      response_type: 'code',
      redirect_uri: redirectUri(),
      code_challenge_method: 'S256',
      code_challenge: challenge,
      scope: SCOPES,
    });
    location.href = `${AUTH}?${params}`;
  },

  disconnect() {
    store.remove('spotifyToken');
  },

  // Da chiamare all'avvio: se Spotify ci ha rimandato qui con ?code=..., completa il login.
  async handleRedirect() {
    const url = new URL(location.href);
    const code = url.searchParams.get('code');
    const err = url.searchParams.get('error');
    if (!code && !err) return null;
    history.replaceState(null, '', redirectUri());
    if (err) {
      const why = err === 'access_denied' ? 'hai toccato Annulla sulla pagina di Spotify' : err;
      store.set('spotifyLastError', why);
      return { ok: false, error: why };
    }
    const spotifyClientId = cleanClientId(getSettings().spotifyClientId);
    const res = await fetch(TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: spotifyClientId,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri(),
        code_verifier: store.get('spotifyVerifier', ''),
      }),
    });
    if (!res.ok) {
      let why = await res.text();
      try { const j = JSON.parse(why); why = j.error_description || j.error || why; } catch { /* testo semplice */ }
      if (/redirect/i.test(why)) why = 'il Redirect URI salvato su Spotify non è identico a quello di Jarvis';
      else if (/verifier/i.test(why)) why = 'il collegamento è partito da un browser ed è tornato in un altro: rifallo aprendo Jarvis sempre dallo stesso posto';
      else if (/client/i.test(why)) why = 'Spotify non riconosce il Client ID';
      store.set('spotifyLastError', why);
      return { ok: false, error: why };
    }
    store.remove('spotifyLastError');
    this._saveToken(await res.json());
    return { ok: true };
  },

  _saveToken(t) {
    const old = store.get('spotifyToken', {}) || {};
    store.set('spotifyToken', {
      access: t.access_token,
      refresh: t.refresh_token || old.refresh,
      expires: Date.now() + (t.expires_in - 60) * 1000,
    });
  },

  async _token() {
    const t = store.get('spotifyToken', null);
    if (!t) throw new Error('Spotify non è ancora collegato su questo dispositivo: il Signore deve dire «Jarvis, collega Spotify» (o toccare Collega Spotify nelle impostazioni) una volta sola.');
    if (Date.now() < t.expires) return t.access;
    const res = await fetch(TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cleanClientId(getSettings().spotifyClientId),
        grant_type: 'refresh_token',
        refresh_token: t.refresh,
      }),
    });
    if (!res.ok) {
      this.disconnect();
      throw new Error('La sessione Spotify è scaduta: ricollegalo dalle impostazioni.');
    }
    this._saveToken(await res.json());
    return store.get('spotifyToken').access;
  },

  async api(method, path, body) {
    const token = await this._token();
    const res = await fetch(API + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204 || res.status === 202) return null;
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const msg = data?.error?.message || res.statusText;
      if (res.status === 403) throw new Error(`Spotify ha rifiutato il comando (serve Premium?): ${msg}`);
      if (res.status === 404) { const e = new Error('Spotify è chiuso su tutti i dispositivi: va aperta l\'app una volta.'); e.noDevice = true; throw e; }
      throw new Error(`Errore Spotify: ${msg}`);
    }
    return data;
  },

  async _device() {
    const { devices = [] } = (await this.api('GET', '/me/player/devices')) || {};
    if (!devices.length) {
      const e = new Error('Spotify è chiuso su tutti i dispositivi: va aperta l\'app una volta.');
      e.noDevice = true;
      throw e;
    }
    return devices.find((d) => d.is_active) || devices.find((d) => /tablet|smartphone/i.test(d.type)) || devices[0];
  },

  async play(query, type = 'track') {
    const kind = ['track', 'artist', 'album', 'playlist'].includes(type) ? type : 'track';
    const q = new URLSearchParams({ q: query, type: kind, limit: '1' });
    const data = await this.api('GET', `/search?${q}`);
    const item = data?.[`${kind}s`]?.items?.find(Boolean);
    if (!item) return { ok: false, messaggio: `Non ho trovato "${query}" su Spotify.` };
    const device = await this._device();
    const body = kind === 'track' ? { uris: [item.uri] } : { context_uri: item.uri };
    await this.api('PUT', `/me/player/play?device_id=${device.id}`, body);
    const who = item.artists ? ` di ${item.artists.map((a) => a.name).join(', ')}` : '';
    return { ok: true, in_riproduzione: `${item.name}${who}`, dispositivo: device.name };
  },

  // «Metti musica»: senza indicazioni riprende quello che il Signore stava ascoltando;
  // se non c'è niente da riprendere (o si chiede un genere/umore) cerca una playlist adatta.
  async playMusic(mood = '') {
    const device = await this._device();
    const m = String(mood || '').trim();
    if (!m) {
      try {
        await this.api('PUT', `/me/player/play?device_id=${device.id}`); // riprende da dove era rimasto
        await new Promise((r) => setTimeout(r, 900));
        const now = await this.api('GET', '/me/player');
        if (now && now.is_playing && now.item) {
          const who = (now.item.artists || []).map((a) => a.name).join(', ');
          return { ok: true, in_riproduzione: `${now.item.name}${who ? ` di ${who}` : ''}`, ripreso: true, dispositivo: device.name };
        }
      } catch {
        // il dispositivo c'è (lo abbiamo appena trovato): un rifiuto qui vuol dire «niente da riprendere».
        // Si passa alla playlist; se il dispositivo fosse davvero sparito, lo dirà la riproduzione qui sotto.
      }
    }
    const query = m ? (/^musica\b/.test(m) ? m : `musica ${m}`) : 'Hit del momento Italia';
    const q = new URLSearchParams({ q: query, type: 'playlist', limit: '5' });
    const data = await this.api('GET', `/search?${q}`);
    const pl = (data?.playlists?.items || []).find((x) => x && x.uri);
    if (!pl) return { ok: false, messaggio: `Non ho trovato una playlist per "${m || 'musica'}" su Spotify.` };
    await this.api('PUT', `/me/player/play?device_id=${device.id}`, { context_uri: pl.uri });
    try { await this.api('PUT', `/me/player/shuffle?state=true&device_id=${device.id}`); } catch { /* non fondamentale */ }
    return { ok: true, in_riproduzione: `la playlist ${pl.name}`, dispositivo: device.name };
  },

  async control(action, value) {
    switch (action) {
      case 'pausa': await this.api('PUT', '/me/player/pause'); break;
      case 'riprendi': await this.api('PUT', '/me/player/play'); break;
      case 'successivo': await this.api('POST', '/me/player/next'); break;
      case 'precedente': await this.api('POST', '/me/player/previous'); break;
      case 'volume': {
        const v = Math.max(0, Math.min(100, Math.round(Number(value) || 50)));
        await this.api('PUT', `/me/player/volume?volume_percent=${v}`);
        break;
      }
      case 'shuffle': await this.api('PUT', `/me/player/shuffle?state=${value !== 'off'}`); break;
      default: return { ok: false, messaggio: `Azione sconosciuta: ${action}` };
    }
    return { ok: true };
  },

  async nowPlaying() {
    const d = await this.api('GET', '/me/player');
    if (!d || !d.item) return { in_riproduzione: false };
    return {
      in_riproduzione: d.is_playing,
      brano: d.item.name,
      artista: (d.item.artists || []).map((a) => a.name).join(', '),
      volume: d.device?.volume_percent,
      dispositivo: d.device?.name,
    };
  },

  // Abbassa la musica mentre parliamo, e la rialza dopo.
  duck() {
    if (!this._duckP) this._duckP = this._duck().finally(() => { this._duckP = null; }); // una sola richiesta alla volta
    return this._duckP;
  },
  async _duck() {
    if (!this.isConnected() || this._ducked != null) return;
    try {
      const d = await this.api('GET', '/me/player');
      if (d?.is_playing && d.device?.volume_percent > 25) {
        this._ducked = d.device.volume_percent;
        await this.api('PUT', '/me/player/volume?volume_percent=20');
      }
    } catch { /* non fondamentale */ }
  },

  async unduck() {
    if (this._duckP) await this._duckP;
    if (this._ducked == null) return;
    const v = this._ducked;
    this._ducked = null;
    try { await this.api('PUT', `/me/player/volume?volume_percent=${v}`); } catch { /* ignore */ }
  },
};
