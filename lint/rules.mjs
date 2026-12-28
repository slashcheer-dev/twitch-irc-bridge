import { lineAt } from './scan.mjs';

const TEST = /(^|\/)(tests?|fixtures|__tests__)\/|\.(test|spec|integration)\.[cm]?[jt]s$/;
const SCRIPT = /\.[cm]?[jt]s$/;
const WORKFLOW = /(^|\/)\.github\/(workflows|actions)\/.*\.ya?ml$/;
const EXACT = /^(\d+\.\d+\.\d+([-+][\w.+-]+)?|file:.+|npm:.+@\d+\.\d+\.\d+[\w.+-]*)$/;

export const globToRegExp = (glob) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/|\*\*|\*|\?/g, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m])}$`);
export const matcher = (globs = []) => { const all = globs.map(globToRegExp); return (path) => all.some((r) => r.test(path)); };

const hits = (text, pattern) => [...text.matchAll(pattern)].map((m) => ({ index: m.index, line: lineAt(text, m.index), match: m }));
const lines = (text, pattern) => hits(text, pattern).map((h) => h.line);

function closing(text, open) {
  const pairs = { '(': ')', '{': '}', '[': ']' };
  const end = pairs[text[open]];
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === text[open]) depth += 1;
    else if (text[i] === end) { depth -= 1; if (!depth) return i; }
  }
  return text.length;
}

const tryBlocks = (bare) => hits(bare, /\btry\s*\{/g).map(({ index, match }) => { const open = index + match[0].length - 1; return [open, closing(bare, open)]; });

const script = (f) => SCRIPT.test(f.path);
const server = (f, config) => script(f) && !TEST.test(f.path) && config.server(f.path);

export const RULES = {
  'no-comments': {
    says: 'Code comments are banned: say it in a name, a type, a test, a rule or the docs',
    file: (f, config) => (config.frozen(f.path) ? [] : f.comments.map((c) => c.line)),
  },
  'no-silent-catch': {
    says: 'An empty catch hides a failure: handle it, rethrow it or log it',
    file: (f) => (script(f) && !TEST.test(f.path) ? lines(f.bare, /\bcatch\s*(\([^)]*\)\s*)?\{\s*\}|(?<!\.(json|formData|text|arrayBuffer)\(\s*\))\s*\.catch\(\s*\(\s*\w*\s*\)\s*=>\s*(\{\s*\}|null|undefined)\s*\)/g) : []),
  },
  'no-skipped-tests': {
    says: 'A skipped or focused test hides a failure: fix it or delete it',
    file: (f) => (script(f) && TEST.test(f.path) ? lines(f.bare, /\b(test|it|describe)\.(only|todo|fixme)\b|\b(test|it|describe)\.skip\s*\((?!\s*\(\s*\{)|\b(xit|xdescribe|fit|fdescribe)\s*\(/g) : []),
  },
  'no-random': {
    says: 'Server code never uses Math.random: ids and tokens come from crypto, anything else from an argument',
    file: (f, config) => (server(f, config) ? lines(f.bare, /\bMath\.random\b/g) : []),
  },
  'pure-domain': {
    says: 'A domain rule takes the time and its data as arguments: no clock, randomness, network or storage',
    file: (f, config) => (script(f) && config.pure(f.path) ? lines(f.bare, /\bDate\.now\s*\(|\bnew Date\(\s*\)|\bMath\.random\b|\bcrypto\.(randomUUID|getRandomValues)\b|\bfetch\s*\(|\b(local|session)Storage\b/g) : []),
  },
  'no-dev-in-production': {
    says: 'Production code never imports from a dev/ folder',
    file: (f, config) => (server(f, config) && !/\/dev\//.test(f.path) ? lines(f.code, /\b(from|import)\s*\(?\s*['"][^'"]*\/dev\/[^'"]*['"]/g) : []),
  },
  'no-raw-markup': {
    says: 'raw() takes a fixed string: build markup with html`…`, which escapes',
    file: (f) => (script(f) && !TEST.test(f.path) ? hits(f.code, /(?<![\w.$])raw\(\s*/g).filter(({ index, match }) => {
      const start = index + match[0].length;
      if (f.bare.slice(index, index + 3) !== 'raw') return false;
      const quote = f.code[start];
      if (quote === "'" || quote === '"') return false;
      return quote !== '`' || f.code.slice(start, closing(f.bare, index + 3)).includes('${');
    }).map((h) => h.line) : []),
  },
  'bounded-sql': {
    says: 'D1 and Durable Object SQL bind at most 100 values, so IN (…) never grows with the data: use IN (SELECT value FROM json_each(?))',
    file: (f, config) => (server(f, config) ? lines(f.code, /\bIN\s*\(\s*\$\{/g) : []),
  },
  'verified-means-true': {
    says: 'Identity fails closed: accept only email_verified === true, never "not false"',
    file: (f) => (script(f) && !TEST.test(f.path) ? lines(f.bare, /\b\w*verified\s*(===|!==|==|!=)\s*false\b/gi) : []),
  },
  'own-session-key': {
    says: 'A Worker signs with its own SESSION_SECRET: a key made from another credential is shared by every Worker that holds it',
    file: (f, config) => (server(f, config) ? lines(f.code, /\b(importKey|encode|createHmac|createSecretKey|deriveKey|signingKey|seal|open)\s*\([^;]*?\b\w*(CLIENT_SECRET|API_TOKEN|API_KEY)\b/g) : []),
  },
  'mail-results': {
    says: 'Mail.sendMany answers { ok, results }: read .results, and keep the test stand-in the same shape',
    file: (f) => {
      if (!script(f)) return [];
      const calls = lines(f.bare, /\.sendMany\s*\(/g);
      return calls.length && !/\banswersOf\s*\(|\bsendMany\b[^;]*\)\)\??\.results\b|\b(answer|answers|reply|response)\??\.results\b|\{[^{}]*\bresults\b[^{}]*\}\s*=\s*await\s+[\w.?]*sendMany\b/.test(f.bare) ? calls : [];
    },
  },
  'guarded-decode': {
    says: 'decodeURIComponent throws on a malformed address: call it inside try, and answer 400 or 404',
    file: (f, config) => {
      if (!server(f, config)) return [];
      const safe = tryBlocks(f.bare);
      return hits(f.bare, /\bdecodeURIComponent\s*\(/g).filter(({ index }) => !safe.some(([a, b]) => index > a && index < b)).map((h) => h.line);
    },
  },
  'fetch-timeout': {
    says: 'A call to another service carries a signal, so it cannot hang a request: signal: AbortSignal.timeout(…)',
    file: (f, config) => (server(f, config) ? hits(f.bare, /\bawait\s+(this\.)?_?(fetch|fetcher|fetchImpl|doFetch)\s*\(/g).filter(({ index, match }) => {
      const open = index + match[0].length - 1;
      return !/\bsignal\b/.test(f.bare.slice(open, closing(f.bare, open)));
    }).map((h) => h.line) : []),
  },
  'worker-exports': {
    says: 'A Worker entry module exports only handlers and classes: constants and functions live elsewhere',
    file: (f, config) => (config.entry(f.path) ? lines(f.bare, /^export\s+(async\s+)?(function|let|var|enum)\b|^export\s+const\s+\w+\s*(:[^=]+)?=\s*(?!\s*\{)/gm) : []),
  },
  'private-service': {
    says: 'This service has no public surface: workersDev and previewUrls are false, and it has no routes',
    file: (f, config) => {
      if (!config.private || !/(^|\/)cloudflare\.config\.ts$/.test(f.path)) return [];
      const missing = ['workersDev', 'previewUrls'].filter((k) => !new RegExp(`\\b${k}\\s*:\\s*false\\b`).test(f.bare)).map(() => 1);
      return [...missing, ...lines(f.bare, /\b(routes|domains|customDomains)\s*:|\btriggers\.(fetch|route|domain)\b/g)];
    },
  },
  'exact-dependencies': {
    says: 'Dependencies are exact versions, so every install is the same',
    file: (f) => {
      if (!/(^|\/)package\.json$/.test(f.path)) return [];
      const pkg = JSON.parse(f.text);
      return ['dependencies', 'devDependencies', 'optionalDependencies'].flatMap((group) => Object.entries(pkg[group] ?? {}))
        .filter(([, version]) => !EXACT.test(version)).map(([name]) => lineAt(f.text, f.text.indexOf(`"${name}"`)));
    },
  },
  'pinned-actions': {
    says: 'An action is pinned to a full commit SHA: a tag can be moved to other code',
    file: (f) => (WORKFLOW.test(f.path) ? lines(f.code, /\buses:\s*['"]?(?!\.\/)[^\s@'"]+@(?![0-9a-f]{40}\b)/g) : []),
  },
  'fail-closed-workflow': {
    says: 'A workflow step that cannot do its job fails: no exit 0, || true, continue-on-error or a notice instead',
    file: (f) => (WORKFLOW.test(f.path) ? lines(f.code, /\bexit 0\b|\|\|\s*true\b|::notice\b|continue-on-error:\s*(?!false)/g) : []),
  },
  'listed-tests': {
    says: 'Every test file runs: the test script names it, or uses a pattern',
    repo: (files) => files.filter((f) => /(^|\/)package\.json$/.test(f.path)).flatMap((f) => {
      const command = Object.entries(JSON.parse(f.text).scripts ?? {}).filter(([name]) => /^test/.test(name)).map(([, run]) => run).join(' ');
      const named = [...command.matchAll(/[\w./*-]+\.test\.[cm]?[jt]s/g)].map((m) => m[0]);
      const literal = named.filter((n) => !n.includes('*'));
      if (!literal.length) return [];
      const base = f.path.slice(0, -'package.json'.length);
      const folders = new Set(literal.map((n) => base + n.slice(0, n.lastIndexOf('/') + 1)));
      const runs = matcher(named.map((n) => base + n));
      return files.filter((t) => /\.test\.[cm]?[jt]s$/.test(t.path) && folders.has(t.path.slice(0, t.path.lastIndexOf('/') + 1)) && !runs(t.path)).map((t) => ({ path: t.path, line: 1 }));
    }),
  },
  'migration-numbers': {
    says: 'Each migration has its own number, so the order they apply in is certain',
    repo: (files, config) => {
      const seen = new Map();
      return files.filter((f) => /\.sql$/.test(f.path) && config.frozen(f.path)).flatMap((f) => {
        const key = f.path.replace(/([^/]*?)_[^/]*$/, '$1');
        const taken = seen.has(key);
        seen.set(key, f.path);
        return taken ? [{ path: f.path, line: 1 }] : [];
      });
    },
  },
};
