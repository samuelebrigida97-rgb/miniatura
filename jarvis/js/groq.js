// Il cervello veloce: Groq (gratuito, risponde in meno di un secondo). Gemini resta la riserva.
// Groq parla il formato di OpenAI: qui si traduce avanti e indietro dal formato di Gemini che usa il resto di Jarvis.
// Posta, agenda, Drive e foto restano a Gemini: i dati privati del Signore non passano da Groq.
import { store, getSettings } from './store.js';
import { logError } from './brain.js';

const URL_GROQ = 'https://api.groq.com/openai/v1/chat/completions';
// ognuno ha il suo limite gratuito al minuto: se uno è pieno si passa al successivo
const MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'];
// A Groq vanno solo gli strumenti di tutti i giorni (richiesta piccola = veloce e dentro i limiti gratuiti).
// Per tutto il resto Groq passa la mano a Gemini con passa_oltre.
const CORE = new Set(['meteo', 'cerca_sul_web', 'dove_sono', 'imposta_citta', 'cerca_nei_ricordi', 'apri_sul_tablet', 'vai_a_riposo',
  'crea_promemoria', 'elenca_promemoria', 'cancella_promemoria', 'lista_aggiungi', 'lista_leggi', 'lista_rimuovi', 'ricorda',
  'spotify_riproduci', 'spotify_comando', 'spotify_cosa_suona', 'termina_conversazione',
  // questi Groq li può SCEGLIERE (vede solo la domanda): i risultati, privati, poi li legge solo Gemini
  'mail_cerca', 'agenda', 'riepilogo_giornata', 'drive_cerca', 'crea_evento',
  'brainstorming', 'salva_idea', 'leggi_idee', 'casa_stato', 'casa_comando', 'invia_telegram']);
const HANDOFF = {
  type: 'function',
  function: {
    name: 'passa_oltre',
    description: 'Chiamalo SUBITO, senza dire niente, se per rispondere ti serve uno strumento che non hai qui: posta, agenda o Drive quando non vedi i loro strumenti, 3B Studio (ordini, clienti, Instagram, conti, spese), brainstorming o idee salvate, dimenticare un ricordo, cambiare città, foto o documenti da mostrare. Non dire mai che non puoi: passa oltre.',
    parameters: { type: 'object', properties: {} },
  },
};
const short = (s, n) => { s = String(s || ''); return s.length > n ? `${s.slice(0, n)}…` : s; };
const PRIVATE = /^(mail_|drive_|mostra_file|agenda$|crea_evento|riepilogo_giornata)/;

export class GroqError extends Error {
  constructor(kind, message = kind) { super(message); this.kind = kind; }
}

const cold = () => store.get('groqCold', {});
function cool(model, ms) { const c = cold(); c[model] = Date.now() + ms; store.set('groqCold', c); }

// Come nel progetto del video: tutto passa da Groq, tranne quando nella conversazione
// recente ci sono dati privati (posta, agenda, Drive, foto): quelli li vede solo Gemini.
// Groq può comunque DECIDERE di aprire la posta; il risultato poi lo legge Gemini.
export function groqWhy(body) {
  if (!getSettings().groqKey) return 'manca la chiave';
  const recent = (body.contents || []).slice(-6);
  if (recent.some((c) => (c.parts || []).some((p) => p.inlineData || (p.functionCall && PRIVATE.test(p.functionCall.name)) || (p.functionResponse && PRIVATE.test(p.functionResponse.name))))) return 'dati privati';
  const c = cold();
  if (!MODELS.some((m) => !(c[m] > Date.now()))) return 'in pausa';
  return '';
}
export function groqUsable(body) { return !groqWhy(body); }

// ---------- traduzione Gemini -> OpenAI ----------

function schema(s) {
  if (!s || typeof s !== 'object') return s;
  const out = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === 'type') out.type = String(v).toLowerCase();
    else if (k === 'description') out.description = short(v, 60);
    else if (k === 'properties') out.properties = Object.fromEntries(Object.entries(v).map(([n, p]) => [n, schema(p)]));
    else if (k === 'items') out.items = schema(v);
    else out[k] = v;
  }
  return out;
}

function toolsOf(body) {
  return (body.tools?.[0]?.functionDeclarations || []).filter((d) => CORE.has(d.name)).map((d) => ({
    type: 'function',
    function: { name: d.name, description: short(String(d.description || '').split(/(?<=\.)\s/)[0], 120), parameters: d.parameters ? schema(d.parameters) : { type: 'object', properties: {} } },
  }));
}

function messagesOf(body, lite) {
  const msgs = [];
  const sys = lite || body.systemInstruction?.parts?.map((p) => p.text).join('\n');
  if (sys) msgs.push({ role: 'system', content: sys });
  let n = 0;
  const pending = []; // chiamate in attesa di risposta: { id, name }
  // solo le ultime battute: si parte da una domanda del Signore, così il filo resta coerente
  let all = body.contents || [];
  let from = Math.max(0, all.length - 8);
  while (from > 0 && !(all[from].role === 'user' && all[from].parts?.some((p) => typeof p.text === 'string'))) from--;
  all = all.slice(from);
  for (const c of all) {
    const parts = c.parts || [];
    if (c.role === 'model') {
      const text = short(parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join(' ').trim(), 900);
      const calls = parts.filter((p) => p.functionCall).map((p) => {
        const id = p.functionCall.id || `j${n++}`;
        pending.push({ id, name: p.functionCall.name });
        return { id, type: 'function', function: { name: p.functionCall.name, arguments: JSON.stringify(p.functionCall.args || {}) } };
      });
      if (text || calls.length) msgs.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
    } else {
      for (const p of parts) {
        if (p.functionResponse) {
          const fr = p.functionResponse;
          const k = pending.findIndex((x) => (fr.id ? x.id === fr.id : x.name === fr.name));
          const content = short(JSON.stringify(fr.response?.result ?? fr.response ?? {}), 1200);
          if (k >= 0) { msgs.push({ role: 'tool', tool_call_id: pending[k].id, content }); pending.splice(k, 1); }
          else msgs.push({ role: 'user', content: `[risultato di ${fr.name}: ${content}]` });
        }
      }
      const text = short(parts.filter((p) => typeof p.text === 'string').map((p) => p.text).join('\n').trim(), 1500);
      if (text) msgs.push({ role: 'user', content: text });
    }
  }
  // chiamate rimaste senza risposta (cronologia tagliata): OpenAI non le accetta, si tolgono
  const answered = new Set(msgs.filter((m) => m.role === 'tool').map((m) => m.tool_call_id));
  for (const m of msgs) {
    if (m.tool_calls) {
      m.tool_calls = m.tool_calls.filter((t) => answered.has(t.id));
      if (!m.tool_calls.length) { delete m.tool_calls; if (!m.content) m.content = '…'; }
    }
  }
  // risposte di strumenti senza la loro chiamata davanti: diventano testo
  const called = new Set(msgs.flatMap((m) => (m.tool_calls || []).map((t) => t.id)));
  return msgs.map((m) => (m.role === 'tool' && !called.has(m.tool_call_id) ? { role: 'user', content: `[risultato: ${m.content}]` } : m));
}

// ---------- chiamata in streaming ----------

async function call(brain, model, req, { onText, firstMs }) {
  const ctl = new AbortController();
  brain._ctls.add(ctl);
  let emitted = false;
  const fail = (e) => { e.spoken = emitted; return e; };
  let timer = setTimeout(() => ctl.abort('first'), firstMs);
  try {
    let res;
    try {
      res = await fetch(URL_GROQ, {
        method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getSettings().groqKey}` },
        body: JSON.stringify({ ...req, model, stream: true }),
      });
    } catch (e) {
      if (brain.cancelFlag) throw new GroqError('cancelled');
      throw new GroqError(ctl.signal.aborted ? 'timeout' : 'network', String(e));
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      if (res.status === 401) throw new GroqError('bad-key', 'chiave Groq non valida');
      if (res.status === 429) { const s = Number(res.headers.get('retry-after')) || 60; throw new GroqError('quota', `${s}`); }
      if (res.status === 413 || /too large|rate_limit_exceeded/i.test(text)) { const s = Number(res.headers.get('retry-after')) || 20; throw new GroqError('quota', `${s}`); }
      if (res.status === 400 && /reasoning|include_reasoning/i.test(text)) throw new GroqError('no-reasoning', text);
      if (res.status === 404 || /model_not_found|decommissioned/i.test(text)) throw new GroqError('model', text);
      throw new GroqError(res.status >= 500 ? 'overloaded' : 'http', `${res.status} ${text.slice(0, 200)}`);
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = ''; let text = '';
    const calls = [];
    const handle = (line) => {
      if (!line.startsWith('data:')) return;
      const json = line.slice(5).trim();
      if (!json || json === '[DONE]') return;
      let d; try { d = JSON.parse(json); } catch { return; }
      const delta = d.choices?.[0]?.delta || {};
      if (typeof delta.content === 'string' && delta.content) { text += delta.content; emitted = true; onText?.(delta.content); }
      for (const tc of delta.tool_calls || []) {
        const k = tc.index ?? calls.length;
        const c = calls[k] || (calls[k] = { id: '', name: '', args: '' });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
      }
    };
    for (;;) {
      let chunk;
      try { chunk = await reader.read(); } catch (e) {
        if (brain.cancelFlag) throw new GroqError('cancelled');
        throw new GroqError(ctl.signal.aborted ? 'timeout' : 'network', String(e));
      }
      clearTimeout(timer);
      timer = setTimeout(() => ctl.abort('stall'), 30000);
      if (brain.cancelFlag) throw new GroqError('cancelled');
      if (chunk.done) break;
      buf += dec.decode(chunk.value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); }
    }
    if (buf) handle(buf);
    const parts = [];
    if (text.trim()) parts.push({ text });
    for (const c of calls.filter((x) => x && x.name)) {
      let args = {};
      try { args = c.args ? JSON.parse(c.args) : {}; } catch { throw new GroqError('http', 'argomenti dello strumento illeggibili'); }
      // Gemini vuole una "firma" sulla prima chiamata di ogni passo; per le chiamate fatte da un altro modello
      // Google prevede questo contrassegno, così se il seguito passa a Gemini non viene rifiutato.
      const first = !parts.some((x) => x.functionCall);
      parts.push({ functionCall: { name: c.name, args }, ...(first ? { thoughtSignature: 'skip_thought_signature_validator' } : {}) });
    }
    if (!parts.length) throw new GroqError('http', 'risposta vuota');
    return { parts };
  } catch (e) {
    throw fail(e instanceof GroqError ? e : new GroqError('network', String(e)));
  } finally {
    clearTimeout(timer);
    brain._ctls.delete(ctl);
  }
}

// Prova i modelli di Groq dal più bravo; se nessuno va, chi chiama passa a Gemini.
export async function groqGenerate(brain, body, { onText, deep = false } = {}) {
  const req = {
    messages: messagesOf(body, brain.liteSystem),
    temperature: Math.min(body.generationConfig?.temperature ?? 0.8, 1),
    max_completion_tokens: deep ? 4000 : 1200,
  };
  const tools = toolsOf(body);
  if (body.tools) tools.push(HANDOFF);
  if (tools.length) { req.tools = tools; req.tool_choice = 'auto'; }
  const noReasoning = store.get('groqNoReasoning', {});
  let last;
  for (const model of MODELS) {
    if (cold()[model] > Date.now()) continue;
    const r = noReasoning[model] ? req
      : /gpt-oss/.test(model) ? { ...req, reasoning_effort: deep ? 'high' : 'low', include_reasoning: false }
        : /qwen/.test(model) ? { ...req, reasoning_effort: 'none', reasoning_format: 'hidden' } : req;
    const t0 = Date.now();
    try {
      const out = await call(brain, model, r, { onText, firstMs: deep ? 25000 : 4000 });
      if (out.parts.some((p) => p.functionCall?.name === 'passa_oltre')) throw new GroqError('handoff', 'passa a Gemini');
      brain.lastModel = `groq/${model}`;
      brain.lastGroqMs = Date.now() - t0;
      return out;
    } catch (e) {
      if (e.kind === 'no-reasoning') { noReasoning[model] = true; store.set('groqNoReasoning', noReasoning); }
      if (e.kind === 'cancelled' || e.kind === 'bad-key' || e.kind === 'handoff' || e.spoken) throw e;
      logError(`groq ${model}: ${e.kind} ${String(e.message).slice(0, 120)}`);
      if (e.kind === 'quota') cool(model, Math.min(Number(e.message) * 1000 || 30000, 120000));
      else if (e.kind === 'model') cool(model, 24 * 3600e3);
      else if (e.kind === 'timeout' || e.kind === 'overloaded') cool(model, 60e3);
      last = e;
      if (e.kind === 'no-reasoning') { try { return await call(brain, model, req, { onText, firstMs: 6000 }); } catch (e2) { if (e2.spoken || e2.kind === 'cancelled') throw e2; last = e2; } }
    }
  }
  throw last || new GroqError('http', 'nessun modello Groq disponibile');
}

// Prova dalle impostazioni: una frase breve e quanto ci mette.
export async function groqSelfTest(brain) {
  const t0 = Date.now();
  const out = await groqGenerate(brain, { contents: [{ role: 'user', parts: [{ text: 'Prova tecnica: rispondi solo "Cervello veloce operativo, Signore."' }] }] });
  return { text: out.parts.map((p) => p.text || '').join(' ').trim(), secs: (Date.now() - t0) / 1000, model: brain.lastModel };
}

// Ricerca sul web con lo strumento integrato di Groq (browser_search sui modelli gpt-oss): gratis con la stessa chiave.
// La domanda arriva già ripulita dal cervello: niente dati personali nelle ricerche.
export async function groqSearch(query) {
  const key = getSettings().groqKey;
  if (!key) throw new GroqError('bad-key', 'manca la chiave');
  const today = new Date().toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });
  let last;
  for (const model of ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST', signal: ctl.signal,
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: `Oggi è il ${today}. Cerca sul web e riassumi in italiano, in modo conciso e fattuale, con le date quando contano. Niente link né citazioni tra parentesi.` },
            { role: 'user', content: String(query).slice(0, 400) },
          ],
          tools: [{ type: 'browser_search' }], tool_choice: 'required',
          reasoning_effort: 'low', max_completion_tokens: 1500,
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { last = new Error(`${r.status} ${j.error?.message || ''}`.slice(0, 160)); continue; }
      const txt = String(j.choices?.[0]?.message?.content || '').replace(/【[^】]*】/g, '').replace(/\[\d+\]/g, '').trim();
      if (txt) return txt;
      last = new Error('risposta vuota');
    } catch (e) {
      last = e.name === 'AbortError' ? new Error('tempo scaduto') : e;
    } finally { clearTimeout(t); }
  }
  throw last || new Error('ricerca non riuscita');
}
