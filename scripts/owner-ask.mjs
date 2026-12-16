#!/usr/bin/env node
/**
 * Record a question to the owner, and its answer, in the decision ledger (homelab#1113 Phase 1).
 *
 *   node scripts/owner-ask.mjs ask --repo dashnash/stacks --ref '#204' --session <slug> --kind design-choice \
 *       --q "Which table?" --option users --option sessions --rec users [--why "..."] [--class T3] [--asked <UTC>]
 *   node scripts/owner-ask.mjs answer --id d-20261215T2012Z-1a03 --answer users --match yes \
 *       --via chat:<session>/<message uuid> [--note "..."]
 *   node scripts/owner-ask.mjs outcome --pr dashnash/stacks#204 --f F3 --ref dashnash/stacks#210 [--reason ...] [--exclude]
 *   node scripts/owner-ask.mjs via --id d-20261215T2012Z-1a03 --after 2026-12-15T20:12:40Z --session <slug> [--in-session <id>]
 *
 * A port of homelab's src/scripts/decision-ledger/owner_ask.py: the collector there reads the markers both
 * write, so both must write the same bytes. tools/app-conformance/tests/owner-ask.test.ts holds this script to
 * what the Python helper printed for every case in fixtures/owner-ask/cases.json (record.py re-records them).
 *
 * Each command prints a comment body. Post it unchanged (`gh issue comment <n> --body-file -`, or
 * `gh pr comment`) as dashnash-agent: the collector reads markers on stacks only from that account. Nothing
 * here talks to an API. `ask` prints the id, and the second it was asked, on stderr. `via` reads the session's
 * Claude transcripts (only ids and times) and prints the --via of the owner's first message after the ask.
 * It refuses (exit 3) rather than guess: when that message is in the ask's own minute and no --after is given,
 * or when several sessions of the slug have one and no --in-session is given.
 *
 * Exit codes: 0 printed, 1 no owner message in that session, 2 usage or a value the ledger would refuse,
 * 3 via cannot tell which message is the answer.
 */
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION = 'v1';
const CLASSES = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'];
// The kind vocabulary (homelab spec §1), and the class each kind belongs to.
export const KINDS = ['reapprove-pr', 'design-choice', 'plan-choice', 'scope-choice', 'label-choice', 'coordination:hold'];
export const PREFIXED = {
  'approve-pr': null, // approve-pr:area/<x>
  'owner-step': ['bootstrap', 'secret', 'gitea-setting', 'dispatch', 'aws', 'sudo'],
  recovery: ['redispatch', 'rerun', 'runner'],
  session: ['start', 'next-issue', 'dialog'],
  physical: ['hardware', 'device'],
};
export const KIND_CLASS = {
  'approve-pr': 'T1', 'reapprove-pr': 'T2', 'design-choice': 'T3', 'plan-choice': 'T3', 'scope-choice': 'T3',
  'label-choice': 'T3', 'owner-step': 'T4', recovery: 'T5', 'coordination:hold': 'T6', session: 'T7', physical: 'T8',
};
const MATCHES = ['yes', 'partial', 'no'];
const FAILURES = ['F1', 'F2', 'F3', 'F4'];
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REF_RE = /^#[0-9]+$/;
const PR_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#[0-9]+$/;
const ID_RE = /^d-[0-9]{8}T[0-9]{4}Z-[0-9a-f]{4}$/;
const TIME_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2})?Z$/;
const VIA_RE = /^(gitea:https:\/\/\S+|github:https:\/\/\S+|chat:[A-Za-z0-9_.-]+\/[0-9a-f-]{8,})$/;
// Python's str.split() and str.strip() whitespace, so clean() splits where the Python helper does.
const PY_WS = '\\t\\n\\v\\f\\r \\x1c-\\x1f\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const WS_RUN = new RegExp(`[${PY_WS}]+`, 'g');
const pyStrip = (s) => s.replace(new RegExp(`^[${PY_WS}]+|[${PY_WS}]+$`, 'g'), '');
const pyLstrip = (s) => s.replace(new RegExp(`^[${PY_WS}]+`), '');

export class MarkerError extends Error {}

/** Python's repr() of a plain string, as the helper's messages quote values with it. */
function repr(s) {
  const q = s.includes("'") && !s.includes('"') ? '"' : "'";
  return q + s.replaceAll('\\', '\\\\').replaceAll(q, `\\${q}`) + q;
}

const pad = (n) => String(n).padStart(2, '0');
const ymd = (t) => `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
const hm = (t) => `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
/** '2026-12-15T20:12Z': an ask's time is never more precise than the comment's. */
export const stamp = (t) => `${ymd(t)}T${hm(t)}Z`;
const seconds = (t) => `${ymd(t)}T${hm(t)}:${pad(t.getUTCSeconds())}Z`;
export const newId = (t, rand) =>
  `d-${ymd(t).replaceAll('-', '')}T${hm(t).replace(':', '')}Z-${rand ?? randomBytes(2).toString('hex')}`;

/** A date from its parts, or null when the calendar has no such time (month 13, 24:60). */
function utc(y, mo, d, h = 0, mi = 0, s = 0) {
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  const ok = t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d &&
    t.getUTCHours() === h && t.getUTCMinutes() === mi && t.getUTCSeconds() === s && y >= 1;
  return ok ? t : null;
}
/** '2026-12-15T20:12Z' or '…:40Z' -> a date, or null (the shape is TIME_RE's, checked first). */
function parseTime(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?Z$/.exec(s);
  return m ? utc(+m[1], +m[2], +m[3], +m[4], +m[5], m[6] === undefined ? 0 : +m[6]) : null;
}
const realTime = (s) => parseTime(s) !== null;
const idTime = (id) => utc(+id.slice(2, 6), +id.slice(6, 8), +id.slice(8, 10), +id.slice(11, 13), +id.slice(13, 15));

/**
 * Free text made safe for a marker: one line, no backslash, no double quote (so JSON writes no escape),
 * no backtick, no run of tildes, no double hyphen. Meaning survives; exact punctuation does not.
 */
export function clean(text) {
  let s = String(text).split(WS_RUN).filter(Boolean).join(' ');
  s = s.replaceAll('\\', '/').replaceAll('"', "'").replaceAll('`', "'").replace(/~{3,}/g, '~');
  while (s.includes('--')) s = s.replaceAll('--', '-');
  return s;
}

export function kindClass(kind) {
  if (KINDS.includes(kind)) return KIND_CLASS[kind];
  const i = kind.indexOf(':');
  const head = i < 0 ? kind : kind.slice(0, i);
  const tail = i < 0 ? '' : kind.slice(i + 1);
  if (i >= 0 && Object.hasOwn(PREFIXED, head)) {
    const allowed = PREFIXED[head];
    if (allowed === null) {
      if (!/^area\/[a-z0-9-]+$/.test(tail)) throw new MarkerError(`kind ${repr(kind)}: approve-pr takes an area label, e.g. approve-pr:area/ci`);
    } else if (!allowed.includes(tail)) {
      throw new MarkerError(`kind ${repr(kind)}: ${head} takes one of ${allowed.join(', ')}`);
    }
    return KIND_CLASS[head];
  }
  throw new MarkerError(`kind ${repr(kind)} is not in the vocabulary (spec §1)`);
}

function textOk(name, v) {
  if (typeof v !== 'string' || !v) throw new MarkerError(`${name} must be a non-empty string`);
  if (v.includes('\\') || v.includes('"') || v.includes('--') || v.includes('\n') || v.includes('`') || v.includes('~~~')) {
    throw new MarkerError(`${name} holds a backslash, a double quote, a backtick, a double hyphen or a newline: clean() it`);
  }
}

function validateAsk(d) {
  if (!ID_RE.test(d.id) || !idTime(d.id)) throw new MarkerError(`owner-ask: bad id ${repr(d.id)}`);
  if (!TIME_RE.test(d.t) || !realTime(d.t)) throw new MarkerError(`owner-ask: bad time ${repr(d.t)}`);
  if (!REPO_RE.test(d.repo) || !REF_RE.test(d.ref)) throw new MarkerError('owner-ask: repo is owner/name and ref is #<n>');
  if (!CLASSES.includes(d.class)) throw new MarkerError(`owner-ask: class ${repr(d.class)} is not T1-T8`);
  if (kindClass(d.kind) !== d.class) throw new MarkerError(`owner-ask: kind ${repr(d.kind)} belongs to ${kindClass(d.kind)}, not ${d.class}`);
  textOk('session', d.session);
  textOk('q', d.q);
  if (d.options.length < 2 || new Set(d.options).size !== d.options.length) {
    throw new MarkerError('owner-ask: options is a list of at least two distinct options');
  }
  for (const o of d.options) textOk('option', o);
  if (d.rec !== null && !d.options.includes(d.rec)) throw new MarkerError(`owner-ask: rec ${repr(d.rec)} is not one of the options`);
}

function validateAnswer(d) {
  if (!ID_RE.test(d.id) || !idTime(d.id)) throw new MarkerError(`owner-answer: bad id ${repr(d.id)}`);
  if (!TIME_RE.test(d.t) || !realTime(d.t)) throw new MarkerError(`owner-answer: bad time ${repr(d.t)}`);
  textOk('answer', d.answer);
  if (!MATCHES.includes(d.match)) throw new MarkerError(`owner-answer: match is one of ${MATCHES.join(', ')}`);
  if (!VIA_RE.test(d.via)) throw new MarkerError('owner-answer: via is gitea:<url>, github:<url> or chat:<session>/<message uuid>');
  if ('note' in d) textOk('note', d.note);
}

function validateOutcome(d) {
  if (!PR_RE.test(d.pr ?? '')) throw new MarkerError('owner-outcome: pr is owner/name#<n>');
  if (!FAILURES.includes(d.f)) throw new MarkerError(`owner-outcome: f is one of ${FAILURES.join(', ')}`);
  // F4 counts only for a priority/P0 issue, which the collector looks up by this ref.
  if (d.f === 'F4' && !PR_RE.test(d.ref ?? '')) throw new MarkerError("owner-outcome: an F4's ref is the P0 issue, owner/name#<n>");
  // An exclusion names the one failure it removes, so it can never hide a later one.
  if (d.exclude && !d.ref) throw new MarkerError('owner-outcome: an exclusion needs the ref of the failure it excludes');
  for (const k of ['ref', 'reason']) if (k in d) textOk(k, d[k]);
}

const VALIDATE = { ask: validateAsk, answer: validateAnswer, outcome: validateOutcome };

/** The marker line for d, validated. JSON of clean text holds no escape at all. */
export function render(kind, d) {
  VALIDATE[kind](d);
  const body = JSON.stringify(d);
  if (body.includes('\\') || body.includes('--')) throw new MarkerError('marker would hold a backslash or a double hyphen');
  return `<!-- owner-${kind} ${VERSION} ${body} -->`;
}

export function buildAsk(a, t, rand) {
  if (a.asked) {
    // A question already put (in chat, say) and recorded now: its own time, so the answer comes after it.
    if (!TIME_RE.test(a.asked) || !realTime(a.asked)) throw new MarkerError(`--asked ${repr(a.asked)}: give a UTC time like 2026-12-15T20:12Z`);
    t = parseTime(a.asked);
  }
  const cls = a.class || kindClass(a.kind);
  const opts = a.option.map(clean);
  const rec = a.rec ? clean(a.rec) : null;
  const d = { id: newId(t, rand), t: stamp(t), repo: a.repo, ref: a.ref, session: clean(a.session), class: cls,
    kind: a.kind, q: clean(a.q), options: opts, rec };
  const marker = render('ask', d);
  const lines = [`**Owner ask (${cls}, ${a.kind}):** ${d.q}`, ''];
  lines.push(rec ? `Recommended: **${rec}**${a.why ? ` (${clean(a.why)})` : ''}.` : 'No recommendation given.');
  lines.push(`Options: ${opts.map((o) => `**${o}**`).join(', ')}.`);
  lines.push('', marker);
  return { d, body: `${lines.join('\n')}\n` };
}

export function buildAnswer(a, t) {
  const d = { id: a.id, t: stamp(t), answer: clean(a.answer), match: a.match, via: a.via };
  if (a.note) d.note = clean(a.note);
  const marker = render('answer', d);
  return { d, body: `**Owner answer** to \`${a.id}\`: **${d.answer}** (match: ${a.match}).\n\n${marker}\n` };
}

export function buildOutcome(a) {
  const d = { pr: a.pr, f: a.f };
  if (a.ref) d.ref = clean(a.ref);
  if (a.reason) d.reason = clean(a.reason);
  if (a.exclude) d.exclude = true;
  const marker = render('outcome', d);
  return { d, body: `${a.exclude ? 'Excludes' : 'Records'} failure ${a.f} for ${a.pr} in the decision ledger.\n\n${marker}\n` };
}

// Which lines the owner typed: homelab's ledger.py (human_prompt, queued_owner_line, owner_line).
const INJECTED_RE = /^\s*<(task-notification|command-|local-command|system-reminder|bash-|user-memory-input)/;
const INTERRUPTED = '[Request interrupted by user';
const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const texts = (list) => list.filter((x) => isObj(x) && x.type === 'text').map((x) => x.text ?? '').join(' ');

function lineText(d) {
  const c = isObj(d.message) ? d.message.content : undefined;
  if (typeof c === 'string') return c;
  return Array.isArray(c) ? texts(c) : '';
}

/** A line the owner typed: a user entry on the main chain that is not a tool result, meta, injected or a summary. */
export function humanPrompt(d) {
  if (d.type !== 'user' || d.isSidechain || d.isMeta || d.isCompactSummary) return false;
  if ('toolUseResult' in d) {
    // The one tool result the owner writes: their pick in AskUserQuestion.
    const t = d.toolUseResult;
    return isObj(t) && 'answers' in t && 'questions' in t;
  }
  // An older line has no origin; its harness wrappers are caught by ownerLine's INJECTED_RE check.
  if (isObj(d.origin) && d.origin.kind !== 'human') return false;
  if (lineText(d).startsWith(INTERRUPTED)) return false; // a pressed Esc, not words the owner typed
  const c = isObj(d.message) ? d.message.content : undefined;
  if (typeof c === 'string') return pyStrip(c) !== '';
  return Array.isArray(c) && c.some((x) => isObj(x) && x.type === 'text') && !c.some((x) => isObj(x) && x.type === 'tool_result');
}

/** A prompt the owner typed while the agent worked (a queued_command whose origin is human). */
export function queuedOwnerLine(d) {
  const a = d.attachment;
  if (d.type !== 'attachment' || d.isSidechain || !isObj(a) || a.type !== 'queued_command') return false;
  if (!(isObj(a.origin) && a.origin.kind === 'human') || a.commandMode !== 'prompt') return false;
  const p = a.prompt;
  const text = typeof p === 'string' ? p : Array.isArray(p) ? texts(p) : '';
  return pyStrip(text) !== '' && !INJECTED_RE.test(text) && !/^[/!]/.test(pyLstrip(text));
}

/** Any line the owner typed as an answer; a slash or shell command is none, typed or queued. */
export const ownerLine = (d) => (humanPrompt(d) && !INJECTED_RE.test(lineText(d))) || queuedOwnerLine(d);

/** chat:<session>/… names a Morpheus slug (transcripts in <home>-Morpheus-<slug>) or a Claude session id. */
export const sameSession = (session, projectDir, sessionId) => session === sessionId || projectDir.endsWith(`-Morpheus-${session}`);

/** A directory's visible names, sorted; none when it cannot be listed (a file, a broken link), as glob does. */
function visible(dir) {
  try {
    return readdirSync(dir).filter((n) => !n.startsWith('.')).sort();
  } catch {
    return [];
  }
}

/**
 * The owner's first message in `session` at or after `after`, by the ledger's rule: {t, uuid, sid}, and the
 * first of every other session id of the slug. Only that session's files are read, and only ids and times.
 */
export function answerMessage(session, root, after, only) {
  const firsts = new Map();
  const base = root.startsWith('~') ? homedir() + root.slice(1) : root;
  for (const project of visible(base)) {
    const pdir = join(base, project); // a file or a broken link lists nothing
    for (const name of visible(pdir)) {
      if (!name.endsWith('.jsonl')) continue;
      const stem = name.slice(0, -'.jsonl'.length);
      if (!sameSession(session, project, stem)) continue;
      for (const line of readFileSync(join(pdir, name), 'utf8').split('\n')) {
        if (!line.includes('"queued_command"') && !line.includes('"type": "user"') && !line.includes('"type":"user"')) continue;
        let d;
        try {
          d = JSON.parse(line);
        } catch {
          continue;
        }
        if (!isObj(d) || !d.uuid || !d.timestamp || !ownerLine(d)) continue;
        const t = Date.parse(d.timestamp);
        const sid = d.sessionId || stem;
        if (Number.isNaN(t) || (only && sid !== only) || !sameSession(session, project, sid)) continue;
        if (t >= after && (!firsts.has(sid) || t < firsts.get(sid).t)) firsts.set(sid, { t, uuid: d.uuid });
      }
    }
  }
  if (!firsts.size) return null;
  const [sid, first] = [...firsts].reduce((best, e) => (e[1].t < best[1].t ? e : best));
  return { ...first, sid, others: [...firsts.keys()].filter((k) => k !== sid) };
}

const COMMANDS = {
  ask: { required: ['repo', 'ref', 'session', 'kind', 'q', 'option'], values: ['class', 'rec', 'why', 'asked'], lists: ['option'] },
  answer: { required: ['id', 'answer', 'match', 'via'], values: ['note'], choices: { match: MATCHES } },
  outcome: { required: ['pr', 'f'], values: ['ref', 'reason'], flags: ['exclude'], choices: { f: FAILURES } },
  via: { required: ['id', 'session'], values: ['after', 'in-session', 'transcripts'] },
};

class UsageError extends Error {}

/** argparse's contract, for the inputs the helper takes: the last of a repeated value wins, --option appends. */
export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const spec = COMMANDS[cmd];
  if (!spec) throw new UsageError(`a command: ${Object.keys(COMMANDS).join(', ')}`);
  const names = [...spec.required, ...(spec.values ?? []), ...(spec.flags ?? [])];
  const a = { cmd, option: [] };
  for (let i = 0; i < rest.length; i++) {
    let [flag, value] = rest[i].startsWith('--') && rest[i].includes('=') ? [rest[i].slice(0, rest[i].indexOf('=')), rest[i].slice(rest[i].indexOf('=') + 1)] : [rest[i], undefined];
    const name = flag.startsWith('--') ? flag.slice(2) : null;
    if (!name || !names.includes(name)) throw new UsageError(`unrecognized argument ${flag}`);
    if ((spec.flags ?? []).includes(name)) {
      if (value !== undefined) throw new UsageError(`${flag} takes no value`); // argparse: "ignored explicit argument"
      a[name] = true;
      continue;
    }
    if (value === undefined) {
      value = rest[++i];
      if (value === undefined || (value.startsWith('-') && !value.includes(' ') && !/^-\d/.test(value))) throw new UsageError(`${flag} expects a value`);
    }
    if (spec.choices?.[name] && !spec.choices[name].includes(value)) throw new UsageError(`${flag}: one of ${spec.choices[name].join(', ')}`);
    if ((spec.lists ?? []).includes(name)) a[name].push(value);
    else a[name] = value;
  }
  for (const r of spec.required) if (r === 'option' ? !a.option.length : a[r] === undefined) throw new UsageError(`--${r} is required`);
  return a;
}

function via(a, err) {
  if (!ID_RE.test(a.id) || !idTime(a.id)) throw new MarkerError(`bad id ${repr(a.id)}`);
  const minute = idTime(a.id).getTime();
  let asked = minute;
  if (a.after) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/.exec(a.after);
    const t = m && utc(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]);
    if (!t) throw new MarkerError(`--after ${repr(a.after)} is not 2026-12-15T20:12:40Z`);
    asked = t.getTime();
    if (!(minute <= asked && asked < minute + 60_000)) throw new MarkerError(`--after ${a.after} is not in the minute of ${a.id}`);
  }
  const transcripts = a.transcripts ?? '~/.claude/projects';
  const got = answerMessage(a.session, transcripts, asked, a['in-session']);
  if (!got) {
    err.write(`owner_ask: no message from the owner in session ${a.session} since ${a.id} under ${transcripts}\n`);
    return { code: 1 };
  }
  const unsure = [];
  if (!a.after && got.t < minute + 60_000) {
    unsure.push(`the owner's message at ${seconds(new Date(got.t))} is in the ask's own minute and may predate it: give --after (the time \`ask\` printed)`);
  }
  if (got.others.length) {
    const sids = [got.sid, ...got.others].sort();
    unsure.push(`sessions ${sids.join(', ')} of the slug each have an owner message after the ask: give --in-session <the session you asked in>`);
  }
  if (unsure.length) {
    for (const u of unsure) err.write(`owner_ask: ${u}\n`);
    return { code: 3 }; // never a guess: a wrong via would verify
  }
  err.write(`${seconds(new Date(got.t))}\n`);
  return { code: 0, body: `chat:${a.session}/${got.uuid}\n` };
}

/** Run one command. `now` and `rand` are for tests; the CLI uses the clock and a random id part. */
export function main(argv, { out = process.stdout, err = process.stderr, now = () => new Date(), rand } = {}) {
  let a;
  try {
    a = parseArgs(argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    err.write(`usage: owner-ask.mjs {ask,answer,outcome,via} ...\nowner-ask.mjs: error: ${e.message}\n`);
    return 2;
  }
  try {
    let body;
    if (a.cmd === 'ask') {
      const t = a.asked ? undefined : now();
      ({ body } = buildAsk(a, t, rand));
      const id = /"id":"([^"]+)"/.exec(body)[1];
      err.write(`${id}\n`);
      if (t) err.write(`asked ${seconds(t)}\n`); // the id has only the minute: `via --after` takes this
    } else if (a.cmd === 'answer') {
      ({ body } = buildAnswer(a, now()));
    } else if (a.cmd === 'outcome') {
      ({ body } = buildOutcome(a));
    } else {
      const r = via(a, err);
      if (r.code) return r.code;
      body = r.body;
    }
    out.write(body);
    return 0;
  } catch (e) {
    if (!(e instanceof MarkerError)) throw e;
    err.write(`owner_ask: ${e.message}\n`);
    return 2;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
