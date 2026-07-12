// Downloads all external assets (Webflow CDN, fonts, jQuery) into /assets,
// rewrites references to local paths, and prepares forms for Netlify.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'fs';
import { createHash } from 'crypto';
import { join, extname } from 'path';

const root = process.argv[2] || 'raw';
const MAX_FILE = 95 * 1024 * 1024; // GitHub 100MB hard limit safety margin
const assetHosts = /https?:\/\/(?:cdn\.prod\.website-files\.com|assets(?:-global)?\.website-files\.com|uploads-ssl\.webflow\.com|daks2k3a4ib2z\.cloudfront\.net|d3e54v103j8qbb\.cloudfront\.net|ajax\.googleapis\.com|fonts\.googleapis\.com\/css[^\s"'<>()\\,]*|fonts\.gstatic\.com)\/?[^\s"'<>()\\,]*/g;
const textExts = new Set(['.html', '.css', '.js', '.xml', '.txt', '.json', '.svg']);

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function isText(f) {
  return textExts.has(extname(f).toLowerCase());
}

function assetName(url) {
  const h = createHash('sha1').update(url).digest('hex').slice(0, 10);
  let base = url.split('/').pop().split('?')[0];
  try { base = decodeURIComponent(base); } catch (e) { /* keep as is */ }
  base = base.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/-+/g, '-');
  base = base.slice(-80);
  if (!base || base === '-') base = 'asset';
  return h + '-' + base;
}

async function fetchBin(url) {
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, redirect: 'follow' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const ct = res.headers.get('content-type') || '';
  const buf = Buffer.from(await res.arrayBuffer());
  return { buf, ct };
}

mkdirSync(join(root, 'assets'), { recursive: true });
const map = new Map(); // url -> local asset filename
let scanList = walk(root, []).filter(isText);

for (let pass = 0; pass < 3; pass++) {
  const found = new Set();
  for (const f of scanList) {
    const m = readFileSync(f, 'utf8').match(assetHosts) || [];
    for (const u of m) {
      // skip bare hosts like preconnect href="https://fonts.googleapis.com"
      if (u.replace(/^https?:\/\//, '').indexOf('/') > 0) found.add(u);
    }
  }
  const newUrls = Array.from(found).filter((u) => !map.has(u));
  if (newUrls.length === 0) break;
  const nestedTexts = [];
  for (const url of newUrls) {
    try {
      const r = await fetchBin(url);
      if (r.buf.length > MAX_FILE) { console.log('SKIP too large, kept remote:', url); continue; }
      let name = assetName(url);
      if (r.ct.indexOf('text/css') >= 0 && !name.endsWith('.css')) name += '.css';
      if (r.ct.indexOf('javascript') >= 0 && !name.endsWith('.js')) name += '.js';
      const local = join(root, 'assets', name);
      writeFileSync(local, r.buf);
      map.set(url, name);
      if (name.endsWith('.css') || name.endsWith('.js')) nestedTexts.push(local);
      console.log('saved:', url, '->', name);
    } catch (e) {
      console.log('SKIP failed, kept remote:', url, String(e.message || e));
    }
  }
  scanList = nestedTexts; // scan downloaded css/js for nested urls (e.g. font files)
}

// Rewrite all references to local /assets paths
const allTexts = walk(root, []).filter(isText);
for (const f of allTexts) {
  const before = readFileSync(f, 'utf8');
  const after = before.replace(assetHosts, (u) => {
    const n = map.get(u);
    return n ? '/assets/' + n : u;
  });
  if (after !== before) writeFileSync(f, after);
}

// Prepare forms for Netlify: static attributes + neutralize Webflow's JS handler
const htmls = allTexts.filter((f) => f.endsWith('.html'));
for (const f of htmls) {
  let src = readFileSync(f, 'utf8');
  if (src.indexOf('<form') < 0) continue;
  src = src.replace(/<form([^>]*)>/g, (whole, attrs) => {
    if (attrs.indexOf('data-netlify') >= 0) return whole;
    const nm = attrs.match(/name="([^"]+)"/);
    const name = nm ? nm[1] : 'contact';
    let a = attrs.replace(/method="[^"]*"/i, 'method="POST"');
    if (a.indexOf('method=') < 0) a += ' method="POST"';
    a = a.replace(/action="[^"]*"/i, '');
    return '<form' + a + ' action="/thanks.html" data-netlify="true" netlify-honeypot="bp-field">' +
      '<input type="hidden" name="form-name" value="' + name + '">' +
      '<p style="display:none"><input name="bp-field" tabindex="-1" autocomplete="off"></p>';
  });
  if (src.indexOf('__bp_form_fix__') < 0) {
    src = src.replace('</body>',
      '<script id="__bp_form_fix__">window.addEventListener("submit",function(e){e.stopImmediatePropagation();},true);</script></body>');
  }
  writeFileSync(f, src);
}

// Simple thank-you page for form redirects
writeFileSync(join(root, 'thanks.html'),
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Thank you</title>' +
  '<meta http-equiv="refresh" content="4;url=/">' +
  '<style>body{font-family:Arial,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;background:#fff;color:#111}</style>' +
  '</head><body><h1>Thank you! Your message was sent.</h1></body></html>');

console.log('Localized', map.size, 'assets across', allTexts.length, 'text files.');
