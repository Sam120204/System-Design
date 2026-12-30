#!/usr/bin/env node
// Render an Excalidraw diagram: node draw.js <spec.js> <output dir>
// The spec exports { name, draw({ box, txt, arr }) }. See ../examples/agent-rl-loop.js.
const fs = require('fs'), http = require('http'), path = require('path'), os = require('os');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');

const [specPath, outDir] = process.argv.slice(2);
if (!specPath || !outDir) { console.error('usage: node draw.js <spec.js> <output dir>'); process.exit(2); }

const STROKE = { k: '#1e1e1e', b: '#1971c2', g: '#2f9e44', y: '#f08c00', o: '#e8590c', r: '#e03131', v: '#6741d9' };
const FILL = { k: 'transparent', b: '#e7f5ff', g: '#ebfbee', y: '#ffec99', o: '#fff4e6', r: '#fff5f5', v: '#f3f0ff' };
const GAP = 6;

function sheet() {
  const el = [], boxes = {};
  // box(id, x, y, width, height, label, colour, { fs: font size, type: 'diamond' })
  const box = (id, x, y, w, h, text, c = 'k', o = {}) => {
    boxes[id] = { x, y, w, h };
    el.push({ type: o.type || 'rectangle', id, x, y, width: w, height: h, strokeColor: STROKE[c], backgroundColor: FILL[c],
      fillStyle: 'solid', strokeWidth: 2, roughness: 1, roundness: { type: o.type === 'diamond' ? 2 : 3 },
      label: { text, fontSize: o.fs || 18, strokeColor: STROKE.k } });
  };
  // txt(x, y, text, { fs, c })
  const txt = (x, y, text, o = {}) => el.push({ type: 'text', x, y, text, fontSize: o.fs || 20, strokeColor: STROKE[o.c || 'k'] });
  // A side is l, r, t or b, with an optional position along it: 'r.3'
  const at = (id, side) => {
    const b = boxes[id], f = side.length > 1 ? +side.slice(1) : 0.5;
    return { l: [b.x - GAP, b.y + b.h * f], r: [b.x + b.w + GAP, b.y + b.h * f],
      t: [b.x + b.w * f, b.y - GAP], b: [b.x + b.w * f, b.y + b.h + GAP] }[side[0]];
  };
  // arr(from, side, to, side, { via: [[x, y]], sharp, dash, both, c, t: label, tx, ty })
  const arr = (a, sa, b, sb, o = {}) => {
    const pts = [at(a, sa), ...(o.via || []), at(b, sb)], [x, y] = pts[0];
    const span = i => Math.max(...pts.map(p => p[i])) - Math.min(...pts.map(p => p[i]));
    el.push({ type: 'arrow', x, y, points: pts.map(p => [p[0] - x, p[1] - y]), width: span(0), height: span(1),
      strokeColor: STROKE[o.c || 'k'], strokeWidth: 2, roughness: 1, strokeStyle: o.dash ? 'dashed' : 'solid',
      roundness: o.sharp ? null : { type: 2 }, startArrowhead: o.both ? 'arrow' : null, endArrowhead: 'arrow', customData: { a, b } });
    if (o.t) txt(o.tx, o.ty, o.t, { fs: 16, c: o.c });
  };
  return { el, box, txt, arr };
}

// Excalidraw is installed once, outside the repo.
const cache = path.join(os.homedir(), '.cache', 'interview-notes-draw'), root = path.join(cache, 'node_modules');
if (!fs.existsSync(path.join(root, '@excalidraw/excalidraw/dist/excalidraw.production.min.js'))) {
  fs.mkdirSync(cache, { recursive: true });
  execFileSync('npm', ['install', '--prefix', cache, '--no-audit', '--no-fund', '--ignore-scripts',
    '@excalidraw/excalidraw@0.17.6', 'react@18.2.0', 'react-dom@18.2.0'], { stdio: 'inherit' });
}

(async () => {
  const spec = require(path.resolve(specPath)), s = sheet();
  spec.draw(s);
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    if (url === '/') { res.setHeader('content-type', 'text/html; charset=utf-8'); return res.end('<!DOCTYPE html><meta charset=utf-8><div id=r></div>'); }
    const file = path.join(root, url);
    if (!fs.existsSync(file)) { res.statusCode = 404; return res.end(); }
    if (file.endsWith('.js')) res.setHeader('content-type', 'text/javascript; charset=utf-8');
    res.end(fs.readFileSync(file));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.on('pageerror', e => console.error('page error:', e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate(() => { window.EXCALIDRAW_ASSET_PATH = '/@excalidraw/excalidraw/dist/'; });
    for (const f of ['react/umd/react.production.min.js', 'react-dom/umd/react-dom.production.min.js', '@excalidraw/excalidraw/dist/excalidraw.production.min.js'])
      await page.addScriptTag({ url: '/' + f });
    await page.evaluate(async () => {
      const f = new FontFace('Virgil', 'url(/@excalidraw/excalidraw/dist/excalidraw-assets/Virgil.woff2)');
      await f.load(); document.fonts.add(f);
    });
    const out = await page.evaluate(async skeleton => {
      const L = ExcalidrawLib, els = L.convertToExcalidrawElements(skeleton, { regenerateIds: false });
      const byId = Object.fromEntries(els.map(e => [e.id, e]));
      for (const e of els) if (e.type === 'arrow' && e.customData) {
        const { a, b } = e.customData;
        e.startBinding = { elementId: a, focus: 0, gap: 6 }; e.endBinding = { elementId: b, focus: 0, gap: 6 };
        for (const i of [a, b]) byId[i].boundElements = [...(byId[i].boundElements || []), { id: e.id, type: 'arrow' }];
        delete e.customData;
      }
      const problems = [];
      for (const e of els.filter(e => e.type === 'text' && e.containerId)) {
        const box = byId[e.containerId], asked = skeleton.find(q => q.id === box.id);
        if (e.text !== asked.label.text) problems.push(`label wraps, widen the box: ${JSON.stringify(e.text)}`);
        else if (e.width > box.width || box.height > asked.height + 1) problems.push(`label overflows: ${JSON.stringify(e.text)}`);
      }
      const appState = { viewBackgroundColor: '#ffffff', exportBackground: true };
      const blob = await L.exportToBlob({ elements: els, appState, files: null, mimeType: 'image/png', exportPadding: 30,
        getDimensions: (w, h) => ({ width: w * 2, height: h * 2, scale: 2 }) });
      let bin = ''; for (const c of new Uint8Array(await blob.arrayBuffer())) bin += String.fromCharCode(c);
      return { png: btoa(bin), json: L.serializeAsJSON(els, appState, {}, 'local'), problems };
    }, s.el);
    fs.mkdirSync(outDir, { recursive: true });
    const base = path.join(outDir, spec.name);
    fs.writeFileSync(base + '.png', Buffer.from(out.png, 'base64'));
    fs.writeFileSync(base + '.excalidraw', out.json);
    console.log('wrote', base + '.png and .excalidraw');
    out.problems.forEach(p => console.error('PROBLEM', p));
    if (out.problems.length) process.exitCode = 1;
  } finally { await browser.close(); server.close(); }
})().catch(e => { console.error(e); process.exit(1); });
