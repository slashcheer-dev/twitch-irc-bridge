#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { matcher, RULES } from './rules.mjs';
import { languageOf, scan } from './scan.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOWN = 12;
const WIDE = 90;

export function readConfig(raw) {
  const { ignore = [], server = [], pure = [], entry = [], frozen = [], private: isPrivate = false } = raw;
  return { ignore: matcher(ignore), server: matcher(server), pure: matcher(pure), entry: matcher(entry), frozen: matcher(frozen), private: isPrivate };
}

export function readFiles(root, config) {
  return execFileSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z'], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\0').filter((path) => path && !config.ignore(path) && lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile()).sort()
    .map((path) => fileOf(path, readFileSync(join(root, path), 'utf8')));
}

export function fileOf(path, text) {
  const language = languageOf(path, text.slice(0, 200).split('\n', 1)[0]);
  return { path, text, ...(language ? scan(text, language) : { comments: [], code: text, bare: text }) };
}

export function findingsIn(files, config) {
  const found = {};
  for (const [rule, { file, repo }] of Object.entries(RULES)) {
    const all = file ? files.flatMap((f) => file(f, config).map((line) => ({ path: f.path, line }))) : repo(files, config);
    for (const { path, line } of all) ((found[rule] ??= {})[path] ??= []).push(line);
  }
  return found;
}

export const digest = (text) => createHash('sha256').update(text).digest('hex');

export function judge(files, config, baseline) {
  const found = findingsIn(files, config);
  const problems = [];
  const stale = [];
  for (const [rule, paths] of Object.entries(found)) {
    for (const [path, at] of Object.entries(paths)) {
      const allowed = baseline.debt?.[rule]?.[path] ?? 0;
      if (at.length > allowed) problems.push({ rule, path, at, allowed });
    }
  }
  for (const [rule, paths] of Object.entries(baseline.debt ?? {})) {
    for (const [path, allowed] of Object.entries(paths)) if ((found[rule]?.[path]?.length ?? 0) < allowed) stale.push({ rule, path, allowed, now: found[rule]?.[path]?.length ?? 0 });
  }
  const present = new Map(files.filter((f) => config.frozen(f.path)).map((f) => [f.path, f]));
  for (const [path, hash] of Object.entries(baseline.frozen ?? {})) {
    if (!present.has(path)) problems.push({ rule: 'frozen-migrations', path, at: [1], says: 'An applied migration was deleted: add a new one instead' });
    else if (digest(present.get(path).text) !== hash) problems.push({ rule: 'frozen-migrations', path, at: [1], says: 'An applied migration was edited: add a new one instead' });
  }
  for (const [path, f] of present) {
    if (baseline.frozen?.[path]) continue;
    if (f.comments.length) problems.push({ rule: 'no-comments', path, at: f.comments.map((c) => c.line), allowed: 0 });
    else stale.push({ rule: 'frozen-migrations', path, allowed: 'not frozen', now: 'new' });
  }
  return { found, problems, stale };
}

const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : 1)));

export function ratchet(files, config, baseline) {
  const found = findingsIn(files, config);
  const debt = {};
  for (const [rule, paths] of Object.entries(baseline.debt ?? {})) {
    for (const [path, allowed] of Object.entries(paths)) {
      const now = Math.min(allowed, found[rule]?.[path]?.length ?? 0);
      if (now) (debt[rule] ??= {})[path] = now;
    }
  }
  const frozen = { ...baseline.frozen };
  for (const f of files) if (config.frozen(f.path) && !frozen[f.path] && !f.comments.length) frozen[f.path] = digest(f.text);
  return { debt: sorted(debt), frozen: sorted(frozen) };
}

export function firstBaseline(files, config) {
  const debt = Object.fromEntries(Object.entries(findingsIn(files, config)).map(([rule, paths]) => [rule, sorted(Object.fromEntries(Object.entries(paths).map(([path, at]) => [path, at.length])))]));
  return { debt: sorted(debt), frozen: sorted(Object.fromEntries(files.filter((f) => config.frozen(f.path)).map((f) => [f.path, digest(f.text)]))) };
}

const total = (debt) => Object.fromEntries(Object.entries(debt ?? {}).map(([rule, paths]) => [rule, Object.values(paths).reduce((a, b) => a + b, 0)]));

function main(args) {
  const root = dirname(HERE);
  const baselinePath = join(HERE, 'baseline.json');
  const config = readConfig(JSON.parse(readFileSync(join(HERE, 'config.json'), 'utf8')));
  const files = readFiles(root, config);
  const write = (value) => writeFileSync(baselinePath, `${JSON.stringify(value, null, 2)}\n`);
  if (args.includes('--init')) {
    if (existsSync(baselinePath)) { console.error('lint/baseline.json exists. Debt only goes down: use --ratchet.'); return 1; }
    write(firstBaseline(files, config));
  }
  const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {};
  if (args.includes('--ratchet')) { write(ratchet(files, config, baseline)); return main(args.filter((a) => a !== '--ratchet')); }
  const { problems, stale } = judge(files, config, baseline);
  for (const { rule, path, at, allowed = 0, says } of problems) {
    console.error(`\n${path}  ${rule}  ${at.length} found, ${allowed} allowed\n  ${says ?? RULES[rule].says}`);
    const source = files.find((f) => f.path === path)?.text.split('\n') ?? [];
    console.error(`  ${at.slice(0, SHOWN).map((line) => `${path}:${line}  ${(source[line - 1] ?? '').trim().slice(0, WIDE)}`).join('\n  ')}${at.length > SHOWN ? `\n  … and ${at.length - SHOWN} more` : ''}`);
  }
  for (const { rule, path, allowed, now } of stale) console.error(`${path}  ${rule}  baseline says ${allowed}, now ${now}: run npm run lint:ratchet`);
  const debt = Object.entries(total(baseline.debt));
  console.log(`lint: ${files.length} files, ${problems.length} new problems${debt.length ? `; debt ${debt.map(([rule, n]) => `${rule} ${n}`).join(', ')}` : ', no debt'}`);
  return problems.length || stale.length ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
