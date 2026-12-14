// Pure helpers (no vscode import) so they can be tested on their own.
const fs = require('fs');
const path = require('path');

const ID_RE = /[0-9a-f]{24}/;

function extractId(text) {
  const m = ID_RE.exec(text || '');
  return m ? m[0] : undefined;
}

// Returns the balanced {...} group starting at text[start] === '{', without the outer braces.
function braceGroup(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') { i++; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(start + 1, i);
  }
  return undefined;
}

function titleToSlug(tex) {
  const src = tex.replace(/(^|[^\\])%.*/g, '$1');
  const m = /\\title(?![a-zA-Z])\s*(?:\[[^\]]*\])?\s*\{/.exec(src);
  if (!m) return '';
  let t = braceGroup(src, m.index + m[0].length - 1);
  if (t === undefined) return '';
  t = t.replace(/\\[vh]space\*?\s*\{[^}]*\}/g, '')
       .replace(/\\\\/g, ' ')
       .replace(/\\[a-zA-Z]+\*?/g, '')
       .replace(/[{}]/g, '');
  if (/^\s*\S{3,}[^:]*:/.test(t)) t = t.replace(/:[\s\S]*/, ''); // "Name: long subtitle" -> "Name"
  let slug = t.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
  if (slug.length > 40) slug = slug.slice(0, 40).replace(/-[^-]*$/, '');
  return slug;
}

function texFiles(dir) {
  const list = (d) => {
    try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; }
  };
  const top = list(dir);
  const out = [];
  if (top.some((e) => e.isFile() && e.name === 'main.tex')) out.push(path.join(dir, 'main.tex'));
  for (const e of top) if (e.isFile() && e.name.endsWith('.tex') && e.name !== 'main.tex') out.push(path.join(dir, e.name));
  for (const e of top) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    for (const f of list(path.join(dir, e.name))) {
      if (f.isFile() && f.name.endsWith('.tex')) out.push(path.join(dir, e.name, f.name));
    }
  }
  return out;
}

// Folder name suggestion from \title{...} of a root .tex file; '' if none found.
function suggestName(dir) {
  // Root files first, then any file (the \title often lives in an \input preamble).
  for (const rootsOnly of [true, false]) {
    for (const f of texFiles(dir)) {
      let tex;
      try { tex = fs.readFileSync(f, 'utf8'); } catch { continue; }
      if (rootsOnly && !/^[^%\n]*\\documentclass/m.test(tex)) continue;
      const slug = titleToSlug(tex);
      if (slug) return slug;
    }
  }
  return '';
}

// Existing clone of this Overleaf project inside reposDir, preferring one not named after the id.
function findExisting(reposDir, id) {
  let entries;
  try { entries = fs.readdirSync(reposDir, { withFileTypes: true }); } catch { return undefined; }
  let fallback;
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    let cfg;
    try { cfg = fs.readFileSync(path.join(reposDir, e.name, '.git', 'config'), 'utf8'); } catch { continue; }
    if (!new RegExp(`git\\.overleaf\\.com/${id}\\s*$`, 'm').test(cfg)) continue;
    const p = path.join(reposDir, e.name);
    if (!ID_RE.test(e.name)) return p;
    fallback = fallback || p;
  }
  return fallback;
}

function sanitizeName(name) {
  return name.trim().replace(/[\/\s]+/g, '-');
}

// "My Paper - Online LaTeX Editor Overleaf" (browser tab title) -> "My-Paper"
function tabTitleToName(title) {
  return (title || '')
    .replace(/\s*[-–—|]\s*Online LaTeX Editor,?\s*Overleaf\s*$/i, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|-+$/g, '');
}

module.exports = { tabTitleToName, extractId, titleToSlug, suggestName, findExisting, sanitizeName };
