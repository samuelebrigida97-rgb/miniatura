// Il "ponte Google" di Jarvis: un piccolo programma che gira sul TUO account Google (Google Apps Script)
// e fa da tramite tra Jarvis e Gmail, Calendar e Drive. Niente server, niente costi.
// Jarvis lo mostra già pronto da copiare in ⚙ → Google, con il codice segreto dentro.
// Qui sotto c'è il modello: SEGRETO_JARVIS viene sostituito da Jarvis prima della copia.

export const PONTE_VERSIONE = 3;

export function ponteScript(segreto) {
  return `// Ponte Google di Jarvis, versione ${PONTE_VERSIONE}. Non modificare.
const SEGRETO = '${segreto}';

function doPost(e) {
  let req = {};
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out({ errore: 'richiesta non valida' }); }
  if (req.s !== SEGRETO) return out({ errore: 'codice segreto sbagliato' });
  try {
    const f = AZIONI[req.a];
    if (!f) return out({ errore: 'azione sconosciuta: ' + req.a });
    return out({ ok: true, dati: f(req.p || {}) });
  } catch (err) {
    return out({ errore: String(err && err.message || err) });
  }
}
function doGet() { return out({ ok: true, ponte: 'Jarvis', versione: ${PONTE_VERSIONE} }); }
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
// con il fuso orario dentro: il tablet la converte nella sua ora, qualunque sia il fuso del progetto
function iso(d) { return d ? Utilities.formatDate(d, Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm:ssXXX") : ''; }
function taglia(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; }

// tutte le conversazioni in un colpo solo (getMessagesForThreads): molto più veloce che una alla volta
function riassunti(ts) {
  const tutti = GmailApp.getMessagesForThreads(ts);
  return ts.map((t, i) => {
    const ms = tutti[i]; const m = ms[ms.length - 1];
    return { id: t.getId(), oggetto: ms[0].getSubject(), da: m.getFrom(), data: iso(m.getDate()),
      anteprima: taglia(m.getPlainBody().replace(/\\s+/g, ' '), 200), non_letta: ms.some((x) => x.isUnread()), messaggi: ms.length };
  });
}

// SwitchBot (domotica): il servizio di SwitchBot non accetta richieste dalle pagine web, il ponte sì.
// Firma ogni richiesta con il token e il segreto dell'app SwitchBot, che arrivano dal tablet e non restano qui.
function switchbot(p) {
  const percorso = String(p.percorso || 'devices');
  if (!new RegExp('^devices(/[A-Za-z0-9_-]+/(commands|status))?$').test(percorso)) throw new Error('percorso non permesso');
  const t = String(Date.now()); const nonce = Utilities.getUuid();
  const sign = Utilities.base64Encode(Utilities.computeHmacSha256Signature(String(p.token) + t + nonce, String(p.segreto)));
  const opt = { method: p.corpo ? 'post' : 'get', muteHttpExceptions: true,
    headers: { Authorization: String(p.token), sign: sign, t: t, nonce: nonce } };
  if (p.corpo) { opt.contentType = 'application/json; charset=utf8'; opt.payload = JSON.stringify(p.corpo); }
  const r = UrlFetchApp.fetch('https://api.switch-bot.com/v1.1/' + percorso, opt);
  let j = {}; try { j = JSON.parse(r.getContentText()); } catch (err) { throw new Error('SwitchBot risponde ' + r.getResponseCode()); }
  if (r.getResponseCode() === 401) throw new Error('SwitchBot rifiuta token o segreto');
  if (j.statusCode !== 100) throw new Error('SwitchBot: ' + (j.message || j.statusCode));
  return j.body;
}

const AZIONI = {
  switchbot: (p) => switchbot(p),
  prova: () => ({ email: Session.getActiveUser().getEmail(), fuso: Session.getScriptTimeZone(), versione: ${PONTE_VERSIONE} }),

  mail_cerca: (p) => riassunti(GmailApp.search(String(p.q || 'in:inbox'), 0, Math.min(25, p.n || 8))),

  mail_leggi: (p) => {
    const t = GmailApp.getThreadById(String(p.id)); if (!t) throw new Error('conversazione non trovata');
    return { oggetto: t.getFirstMessageSubject(), messaggi: t.getMessages().slice(-5).map((m) => ({
      id: m.getId(), da: m.getFrom(), a: m.getTo(), data: iso(m.getDate()),
      allegati: m.getAttachments().map((x) => x.getName()), testo: taglia(m.getPlainBody().replace(/\\n{3,}/g, '\\n\\n'), 2500) })) };
  },

  mail_bozza: (p) => {
    const d = p.rispondi_a ? GmailApp.getMessageById(String(p.rispondi_a)).createDraftReply(String(p.testo || ''))
      : GmailApp.createDraft(String(p.a || ''), String(p.oggetto || ''), String(p.testo || ''));
    return { id: d.getId() };
  },

  // parte solo quando il Signore tocca INVIA sullo schermo
  mail_invia: (p) => { GmailApp.getDraft(String(p.id)).send(); return { inviata: true }; },

  agenda: (p) => {
    const da = new Date(p.da), a = new Date(p.a); const out = [];
    CalendarApp.getAllCalendars().forEach((c) => {
      if (c.isHidden()) return;
      c.getEvents(da, a).forEach((e) => out.push({ id: e.getId(), titolo: e.getTitle(), inizio: iso(e.getStartTime()), fine: iso(e.getEndTime()),
        tutto_il_giorno: e.isAllDayEvent(), luogo: e.getLocation() || undefined, calendario: c.getName() }));
    });
    return out.sort((x, y) => x.inizio < y.inizio ? -1 : 1).slice(0, 60);
  },

  evento_crea: (p) => {
    const e = CalendarApp.getDefaultCalendar().createEvent(String(p.titolo), new Date(p.inizio), new Date(p.fine), p.luogo ? { location: String(p.luogo) } : {});
    return { id: e.getId(), titolo: e.getTitle(), inizio: iso(e.getStartTime()) };
  },

  drive_cerca: (p) => {
    const it = DriveApp.searchFiles(String(p.q || 'trashed = false')); const out = []; const n = Math.min(20, p.n || 8);
    while (it.hasNext() && out.length < n) {
      const f = it.next();
      out.push({ id: f.getId(), nome: f.getName(), tipo: f.getMimeType(), data: iso(f.getLastUpdated()), mb: Math.round(f.getSize() / 1e5) / 10, url: f.getUrl() });
    }
    return out;
  },

  drive_cartelle: (p) => {
    const it = DriveApp.searchFolders(String(p.q)); const out = [];
    while (it.hasNext() && out.length < 3) { const f = it.next(); out.push({ id: f.getId(), nome: f.getName() }); }
    return out;
  },

  drive_in_cartella: (p) => {
    const it = DriveApp.getFolderById(String(p.id)).searchFiles(String(p.q || 'trashed = false')); const out = []; const n = Math.min(20, p.n || 8);
    while (it.hasNext() && out.length < n) {
      const f = it.next();
      out.push({ id: f.getId(), nome: f.getName(), tipo: f.getMimeType(), data: iso(f.getLastUpdated()), mb: Math.round(f.getSize() / 1e5) / 10, url: f.getUrl() });
    }
    return out;
  },

  // la foto arriva intera, in base64; Jarvis la rimpicciolisce sul tablet
  drive_foto: (p) => {
    const f = DriveApp.getFileById(String(p.id));
    if (f.getSize() > 20e6) throw new Error('foto troppo grande');
    const b = f.getBlob();
    return { nome: f.getName(), tipo: b.getContentType(), base64: Utilities.base64Encode(b.getBytes()), url: f.getUrl() };
  },

  drive_testo: (p) => {
    const f = DriveApp.getFileById(String(p.id)); const t = f.getMimeType(); let testo = '';
    if (t === MimeType.GOOGLE_DOCS) testo = DocumentApp.openById(f.getId()).getBody().getText();
    else if (t === MimeType.GOOGLE_SHEETS) testo = SpreadsheetApp.openById(f.getId()).getSheets().slice(0, 3).map((s) => s.getName() + ':\\n' + s.getDataRange().getDisplayValues().slice(0, 200).map((r) => r.join(' | ')).join('\\n')).join('\\n\\n');
    else if (t === MimeType.GOOGLE_SLIDES) testo = SlidesApp.openById(f.getId()).getSlides().map((s, i) => 'Slide ' + (i + 1) + ': ' + s.getShapes().map((sh) => { try { return sh.getText().asString(); } catch (err) { return ''; } }).join(' ')).join('\\n');
    else if (/^text\\//.test(t)) testo = f.getBlob().getDataAsString();
    else throw new Error('questo tipo di file si apre solo in Drive');
    return { nome: f.getName(), testo: taglia(testo, 30000), url: f.getUrl() };
  },
};
`;
}
