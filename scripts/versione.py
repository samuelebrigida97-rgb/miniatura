#!/usr/bin/env python3
"""Imposta la versione di Jarvis ovunque serva: python3 scripts/versione.py 4.2

Ogni file JavaScript viene caricato con ?v=<versione> (mappa degli import in index.html),
così i browser non possono mai mischiare file vecchi e nuovi dopo un aggiornamento."""
import json, pathlib, re, sys

v = sys.argv[1]
root = pathlib.Path(__file__).resolve().parent.parent / 'jarvis'
js = sorted(p.name for p in (root / 'js').glob('*.js'))
imap = {'imports': {f'./js/{n}': f'./js/{n}?v={v}' for n in js}}
block = ('  <script type="importmap" id="versioni">' + json.dumps(imap, separators=(',', ':')) + '</script>\n'
         f'  <script type="module" src="js/main.js?v={v}"></script>')
html = (root / 'index.html').read_text()
html, n = re.subn(r'(  <script type="importmap" id="versioni">.*?</script>\n)?  <script type="module" src="js/main\.js[^"]*"></script>', lambda m: block, html, flags=re.S)
assert n == 1, 'script di main.js non trovato'
html = re.sub(r'href="css/style\.css[^"]*"', f'href="css/style.css?v={v}"', html)  # lo stile nuovo arriva subito, senza cache vecchia
(root / 'index.html').write_text(html)
main = (root / 'js' / 'main.js').read_text()
main, n = re.subn(r"const JARVIS_VERSION = '[^']*';", f"const JARVIS_VERSION = '{v}';", main)
assert n == 1
(root / 'js' / 'main.js').write_text(main)
(root / 'version.json').write_text(json.dumps({'version': v}) + '\n')
sw = (root / 'sw.js').read_text()
sw = re.sub(r"const CACHE = 'jarvis-v[^']*';", f"const CACHE = 'jarvis-v{v}';", sw)
(root / 'sw.js').write_text(sw)
print('versione', v, '-', len(js), 'file')
