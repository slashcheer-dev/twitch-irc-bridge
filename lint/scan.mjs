const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'instanceof', 'yield', 'await', 'default', 'extends']);
const REGEX_AFTER_PAREN = new Set(['if', 'while', 'for', 'with']);
const DOCKER_DIRECTIVE = /^#\s*(syntax|escape|check)=/;
const WORD = /[\p{L}\p{N}_$]/u;

class Sheet {
  constructor(text) {
    this.text = text;
    this.comments = [];
    this.strings = [];
  }

  comment(start, end) { this.comments.push([start, end]); }

  string(start, end) { if (end > start) this.strings.push([start, end]); }

  result() {
    return {
      comments: this.comments.map(([start, end]) => ({ start, end, line: lineAt(this.text, start), text: this.text.slice(start, end) })),
      code: blank(this.text, this.comments),
      bare: blank(this.text, [...this.comments, ...this.strings]),
    };
  }
}

export const lineAt = (text, index) => {
  let line = 1;
  for (let i = text.indexOf('\n'); i !== -1 && i < index; i = text.indexOf('\n', i + 1)) line += 1;
  return line;
};

export function blank(text, ranges) {
  const out = [];
  let at = 0;
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (start < at) continue;
    out.push(text.slice(at, start), text.slice(start, end).replace(/[^\n]/g, ' '));
    at = end;
  }
  out.push(text.slice(at));
  return out.join('');
}

const endOfLine = (text, i) => { const n = text.indexOf('\n', i); return n === -1 ? text.length : n; };
const after = (text, needle, i) => { const n = text.indexOf(needle, i); return n === -1 ? text.length : n + needle.length; };

function quoted(text, i, quote) {
  let at = i + 1;
  while (at < text.length && text[at] !== quote && text[at] !== '\n') at += text[at] === '\\' ? 2 : 1;
  return Math.min(at + 1, text.length);
}

function script(sheet, from = 0, to = sheet.text.length, closing = null) {
  const { text } = sheet;
  const parens = [];
  let depth = 0;
  let word = '';
  let operand = false;
  let i = from;
  while (i < to) {
    const c = text[i];
    const next = text[i + 1];
    if (/\s/.test(c)) { i += 1; continue; }
    if (c === '/' && next === '/') { const end = Math.min(endOfLine(text, i), to); sheet.comment(i, end); i = end; continue; }
    if (c === '/' && next === '*') { const end = after(text, '*/', i + 2); sheet.comment(i, end); i = end; continue; }
    if (c === '"' || c === "'") { const end = quoted(text, i, c); sheet.string(i + 1, end - 1); i = end; word = ''; operand = true; continue; }
    if (c === '`') { i = template(sheet, i, to); word = ''; operand = true; continue; }
    if (c === '/' && !operand) { const end = regex(text, i); sheet.string(i + 1, end - 1); i = end; word = ''; operand = true; continue; }
    if (WORD.test(c)) {
      let end = i + 1;
      while (end < to && WORD.test(text[end])) end += 1;
      const dotted = text[i - 1] === '.' && text[i - 2] !== '.';
      word = dotted ? '' : text.slice(i, end);
      operand = !REGEX_AFTER_WORD.has(word);
      i = end;
      continue;
    }
    if (c === '(') { parens.push(word); operand = false; } else if (c === ')') operand = !REGEX_AFTER_PAREN.has(parens.pop());
    else if (c === ']') operand = true;
    else if (c === '{') { depth += 1; operand = false; } else if (c === '}') {
      if (closing && depth === 0) return i;
      depth -= 1;
      operand = false;
    } else if ((c === '+' || c === '-') && next === c) { i += 2; word = ''; continue; } else operand = false;
    word = '';
    i += 1;
  }
  return to;
}

function regex(text, i) {
  let set = false;
  let at = i + 1;
  while (at < text.length && text[at] !== '\n') {
    if (text[at] === '\\') { at += 2; continue; }
    if (text[at] === '[') set = true;
    else if (text[at] === ']') set = false;
    else if (text[at] === '/' && !set) return at + 1;
    at += 1;
  }
  return at;
}

function template(sheet, i, to) {
  const { text } = sheet;
  let start = i + 1;
  let at = start;
  while (at < to) {
    if (text[at] === '\\') { at += 2; continue; }
    if (text[at] === '`') { sheet.string(start, at); return at + 1; }
    if (text[at] === '$' && text[at + 1] === '{') {
      sheet.string(start, at);
      at = script(sheet, at + 2, to, '}') + 1;
      start = at;
      continue;
    }
    at += 1;
  }
  return to;
}

function css(sheet, from = 0, to = sheet.text.length) {
  const { text } = sheet;
  let i = from;
  while (i < to) {
    if (text.startsWith('/*', i)) { const end = after(text, '*/', i + 2); sheet.comment(i, end); i = end; } else if (text[i] === '"' || text[i] === "'") i = quoted(text, i, text[i]);
    else i += 1;
  }
}

function html(sheet) {
  const { text } = sheet;
  const lower = text.toLowerCase();
  let i = 0;
  while (i < text.length) {
    if (text.startsWith('<!--', i)) { const end = after(text, '-->', i + 4); sheet.comment(i, end); i = end; continue; }
    const tag = /^<(script|style)\b[^>]*>/i.exec(text.slice(i, i + 4000));
    if (tag) {
      const start = i + tag[0].length;
      const close = lower.indexOf(`</${tag[1].toLowerCase()}`, start);
      const end = close === -1 ? text.length : close;
      if (tag[1].toLowerCase() === 'style') css(sheet, start, end);
      else if (!/type="(?!module|text\/javascript)/i.test(tag[0])) script(sheet, start, end);
      i = end + 1;
      continue;
    }
    i += 1;
  }
}

function shell(sheet, from = 0, to = sheet.text.length) {
  const { text } = sheet;
  const heredocs = [];
  let i = from;
  while (i < to) {
    const c = text[i];
    if (c === '\\') { i += 2; continue; }
    if (c === "'") { const end = Math.min(after(text, "'", i + 1), to); i = end; continue; }
    if (c === '"') { i = doubleQuoted(text, i, to); continue; }
    if (c === '#' && (i === from || /[\s;(]/.test(text[i - 1]))) {
      const end = Math.min(endOfLine(text, i), to);
      if (!(i === 0 && text[1] === '!')) sheet.comment(i, end);
      i = end;
      continue;
    }
    const doc = c === '<' && text[i - 1] !== '<' ? /^<<-?\s*(['"]?)([A-Za-z_]\w*)\1/.exec(text.slice(i, i + 80)) : null;
    if (doc) { heredocs.push(doc[2]); i += doc[0].length; continue; }
    if (c === '\n' && heredocs.length) {
      let at = i + 1;
      while (heredocs.length && at < to) {
        const end = Math.min(endOfLine(text, at), to);
        if (text.slice(at, end).trim() === heredocs[0]) heredocs.shift();
        at = end + 1;
      }
      i = Math.min(at - 1, to);
      if (text[i] === '\n') i += 1;
      continue;
    }
    i += 1;
  }
}

function doubleQuoted(text, i, to) {
  let at = i + 1;
  while (at < to && text[at] !== '"') {
    if (text[at] === '\\') at += 2;
    else if (text[at] === '$' && text[at + 1] === '(') at = substitution(text, at + 2, to);
    else at += 1;
  }
  return Math.min(at + 1, to);
}

function substitution(text, i, to) {
  let depth = 1;
  let at = i;
  while (at < to && depth) {
    if (text[at] === '\\') { at += 2; continue; }
    if (text[at] === "'") { at = after(text, "'", at + 1); continue; }
    if (text[at] === '"') { at = doubleQuoted(text, at, to); continue; }
    if (text[at] === '(') depth += 1;
    else if (text[at] === ')') depth -= 1;
    at += 1;
  }
  return at;
}

function yaml(sheet) {
  const { text } = sheet;
  let at = 0;
  while (at < text.length) {
    const end = endOfLine(text, at);
    const cut = hashIn(text, at, end);
    if (cut !== -1) sheet.comment(cut, end);
    const line = text.slice(at, cut === -1 ? end : cut);
    const block = /^(\s*)(?:- +)?(?:([\w-]+) *: +)?[|>][+-]?\d*\s*$/.exec(line);
    at = end + 1;
    if (!block) continue;
    const start = at;
    while (at < text.length) {
      const stop = endOfLine(text, at);
      const row = text.slice(at, stop);
      if (row.trim() && row.length - row.trimStart().length <= block[1].length) break;
      at = stop + 1;
    }
    if (block[2] === 'run') shell(sheet, start, Math.min(at, text.length));
  }
}

function hashIn(text, from, to) {
  let quote = '';
  for (let i = from; i < to; i += 1) {
    const c = text[i];
    if (quote) { if (c === '\\' && quote === '"') i += 1; else if (c === quote) quote = ''; continue; }
    if ((c === '"' || c === "'") && (i === from || /[\s[{,:(=]/.test(text[i - 1]))) { quote = c; continue; }
    if (c === '#' && (i === from || /\s/.test(text[i - 1]))) return i;
  }
  return -1;
}

function hcl(sheet) {
  const { text } = sheet;
  let i = 0;
  while (i < text.length) {
    if (text[i] === '#' || text.startsWith('//', i)) { const end = endOfLine(text, i); sheet.comment(i, end); i = end; continue; }
    if (text.startsWith('/*', i)) { const end = after(text, '*/', i + 2); sheet.comment(i, end); i = end; continue; }
    if (text[i] === '"') { i = interpolated(text, i); continue; }
    const doc = text[i] === '<' ? /^<<-?([A-Za-z_]\w*)\n/.exec(text.slice(i, i + 80)) : null;
    if (doc) {
      const close = new RegExp(`^[ \\t]*${doc[1]}[ \\t]*$`, 'm');
      const rest = text.slice(i + doc[0].length);
      const found = close.exec(rest);
      i = found ? i + doc[0].length + found.index + found[0].length : text.length;
      continue;
    }
    i += 1;
  }
}

function interpolated(text, i) {
  let at = i + 1;
  while (at < text.length && text[at] !== '"') {
    if (text[at] === '\\') { at += 2; continue; }
    if (text[at] === '$' && text[at + 1] === '{' && text[at - 1] !== '$') {
      let depth = 1;
      at += 2;
      while (at < text.length && depth) {
        if (text[at] === '"') { at = interpolated(text, at); continue; }
        if (text[at] === '{') depth += 1;
        else if (text[at] === '}') depth -= 1;
        at += 1;
      }
      continue;
    }
    at += 1;
  }
  return at + 1;
}

function toml(sheet) {
  const { text } = sheet;
  let i = 0;
  while (i < text.length) {
    const long = ['"""', "'''"].find((q) => text.startsWith(q, i));
    if (long) i = after(text, long, i + 3);
    else if (text[i] === '"') i = quoted(text, i, '"');
    else if (text[i] === "'") i = after(text, "'", i + 1);
    else if (text[i] === '#') { const end = endOfLine(text, i); sheet.comment(i, end); i = end; } else i += 1;
  }
}

function rust(sheet) {
  const { text } = sheet;
  let i = 0;
  while (i < text.length) {
    if (text.startsWith('//', i)) { const end = endOfLine(text, i); sheet.comment(i, end); i = end; continue; }
    if (text.startsWith('/*', i)) {
      let depth = 1;
      let at = i + 2;
      while (at < text.length && depth) {
        if (text.startsWith('/*', at)) { depth += 1; at += 2; } else if (text.startsWith('*/', at)) { depth -= 1; at += 2; } else at += 1;
      }
      sheet.comment(i, at);
      i = at;
      continue;
    }
    const raw = /[rb]/.test(text[i]) && !/\w/.test(text[i - 1] ?? '') ? /^b?r(#*)"/.exec(text.slice(i, i + 20)) : null;
    if (raw) { i = after(text, `"${raw[1]}`, i + raw[0].length); continue; }
    if (text[i] === '"') { let at = i + 1; while (at < text.length && text[at] !== '"') at += text[at] === '\\' ? 2 : 1; i = at + 1; continue; }
    const char = text[i] === "'" ? /^'(?:\\(?:u\{[^}]*\}|x[0-9a-fA-F]{2}|.)|[^\\'])'/u.exec(text.slice(i, i + 16)) : null;
    if (char) { i += char[0].length; continue; }
    i += 1;
  }
}

function sql(sheet) {
  const { text } = sheet;
  let i = 0;
  while (i < text.length) {
    if (text.startsWith('--', i)) { const end = endOfLine(text, i); sheet.comment(i, end); i = end; } else if (text.startsWith('/*', i)) { const end = after(text, '*/', i + 2); sheet.comment(i, end); i = end; } else if (text[i] === "'" || text[i] === '"') i = after(text, text[i], i + 1);
    else i += 1;
  }
}

function hashLines(sheet) {
  const { text } = sheet;
  for (let at = 0; at < text.length; at = endOfLine(text, at) + 1) {
    const line = text.slice(at, endOfLine(text, at));
    if (/^[ \t]*[#;]/.test(line) && !(at === 0 && DOCKER_DIRECTIVE.test(line))) sheet.comment(at + line.search(/[#;]/), at + line.length);
  }
}

const SCANNERS = { script, css, html, shell, yaml, hcl, toml, rust, sql, hashLines };
const BY_EXTENSION = {
  js: 'script', mjs: 'script', cjs: 'script', ts: 'script', jsonc: 'script', css: 'css', html: 'html', svg: 'html', sh: 'shell', yml: 'yaml', yaml: 'yaml',
  tf: 'hcl', hcl: 'hcl', tfvars: 'hcl', toml: 'toml', rs: 'rust', sql: 'sql',
};
const BY_NAME = { Dockerfile: 'hashLines', '.gitignore': 'hashLines', '.dockerignore': 'hashLines', '.npmrc': 'hashLines' };

export function languageOf(path, firstLine = '') {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (BY_NAME[name]) return BY_NAME[name];
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  if (extension === 'example') return languageOf(path.slice(0, -'.example'.length));
  if (BY_EXTENSION[extension]) return BY_EXTENSION[extension];
  if (!extension && /^#!.*\b(ba|z)?sh\b/.test(firstLine)) return 'shell';
  if (!extension && /^#!.*\bnode\b/.test(firstLine)) return 'script';
  return null;
}

export function scan(text, language) {
  const sheet = new Sheet(text);
  if (language === 'script' && text.startsWith('#!')) script(sheet, endOfLine(text, 0));
  else SCANNERS[language](sheet);
  return sheet.result();
}
