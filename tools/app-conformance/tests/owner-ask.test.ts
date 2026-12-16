import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error: plain .mjs script, no types
import { clean, kindClass, KIND_CLASS, KINDS, main, PREFIXED } from '../../../scripts/owner-ask.mjs';

// What homelab's owner_ask.py printed for each case (fixtures/owner-ask/record.py). The collector in homelab
// reads the markers both helpers write, so this one must print the same bytes and exit the same way.
type Case = { name: string; argv: string[]; tree: string | null; stdout: string; stderr: string | null; code: number };
type Tree = ({ project: string; file: string; lines: string[] } | { project: string; link: string })[];
const fixture: { now: string; rand: string; trees: Record<string, Tree>; cases: Case[] } = JSON.parse(
  readFileSync(join(__dirname, 'fixtures/owner-ask/cases.json'), 'utf8'),
);
const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

function root(tree: Tree): string {
  const r = mkdtempSync(join(tmpdir(), 'owner-ask-'));
  roots.push(r);
  for (const e of tree) {
    if ('link' in e) {
      symlinkSync(e.link, join(r, e.project));
      continue;
    }
    mkdirSync(join(r, e.project), { recursive: true });
    writeFileSync(join(r, e.project, `${e.file}.jsonl`), e.lines.map((l) => `${l}\n`).join(''));
  }
  return r;
}

function run(argv: string[], now = fixture.now) {
  let stdout = '';
  let stderr = '';
  const code = main(argv, {
    out: { write: (s: string) => (stdout += s) },
    err: { write: (s: string) => (stderr += s) },
    now: () => new Date(now),
    rand: fixture.rand,
  });
  return { stdout, stderr, code };
}

describe('owner-ask.mjs prints what homelab owner_ask.py prints', () => {
  it('has cases for every command and every exit code', () => {
    const seen = new Set(fixture.cases.map((c) => `${c.argv[0]}:${c.code}`));
    for (const want of ['ask:0', 'ask:2', 'answer:0', 'answer:2', 'outcome:0', 'outcome:2', 'via:0', 'via:1', 'via:2', 'via:3']) {
      expect(seen.has(want), want).toBe(true);
    }
  });

  it.each(fixture.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const r = c.tree === null ? null : root(fixture.trees[c.tree]!);
    const got = run(c.argv.map((a) => (r ? a.replaceAll('$ROOT', r) : a)));
    const fix = (s: string) => (r ? s.replaceAll(r, '$ROOT') : s);
    expect(got.code, 'exit code').toBe(c.code);
    expect(fix(got.stdout), 'stdout').toBe(c.stdout);
    if (c.stderr !== null) expect(fix(got.stderr), 'stderr').toBe(c.stderr);
    else expect(got.stderr).toMatch(/^usage: /); // argparse's own usage text, not compared
  });
});

describe('owner-ask.mjs on its own', () => {
  it('reads the clock once: the id and the second it prints agree across a minute', () => {
    const ticks = ['2026-12-15T20:12:59Z', '2026-12-15T20:13:00Z'];
    let stderr = '';
    main(['ask', '--repo', 'dashnash/stacks', '--ref', '#1', '--session', 's', '--kind', 'design-choice', '--q', 'Q?', '--option', 'a', '--option', 'b'],
      { out: { write: () => {} }, err: { write: (s: string) => (stderr += s) }, now: () => new Date(ticks.shift()!), rand: '1a03' });
    expect(stderr).toBe('d-20261215T2012Z-1a03\nasked 2026-12-15T20:12:59Z\n');
  });

  it('makes a random id part when none is given', () => {
    let stderr = '';
    main(['ask', '--repo', 'dashnash/stacks', '--ref', '#1', '--session', 's', '--kind', 'design-choice', '--q', 'Q?', '--option', 'a', '--option', 'b'],
      { out: { write: () => {} }, err: { write: (s: string) => (stderr += s) }, now: () => new Date(fixture.now) });
    expect(stderr.split('\n')[0]).toMatch(/^d-20261215T2012Z-[0-9a-f]{4}$/);
  });

  it('has the vocabulary of homelab ledger_markers.py', () => {
    const kinds = [...KINDS, ...Object.keys(PREFIXED)];
    expect(Object.keys(KIND_CLASS).sort()).toEqual(kinds.filter((k) => !k.includes(':') || k === 'coordination:hold').sort());
    expect(kindClass('approve-pr:area/ci')).toBe('T1');
    expect(kindClass('physical:hardware')).toBe('T8');
  });

  it('cleans what would break a marker, and nothing else', () => {
    expect(clean(' a \t b\n')).toBe('a b');
    expect(clean('a---b ~~~~ `c` "d" e\\f')).toBe("a-b ~ 'c' 'd' e/f");
    expect(clean('plain words, kept.')).toBe('plain words, kept.');
  });
});

describe('the rule, where agents read it', () => {
  const repo = join(__dirname, '../../..');
  const skill = readFileSync(join(repo, '.claude/skills/owner-ask/SKILL.md'), 'utf8');

  /** A command line split as a shell would, for the plain quoting the skill uses. */
  function words(line: string): string[] {
    const out: string[] = [];
    for (const m of line.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]!);
    return out;
  }

  it('runs every helper command in the skill, each printing one marker', () => {
    const lines = [...skill.matchAll(/```bash\n([\s\S]*?)```/g)].flatMap((m) => m[1]!.split('\n'))
      .map((l) => l.trim()).filter((l) => l.startsWith('node scripts/owner-ask.mjs '));
    expect(lines.map((l) => words(l)[2]).sort()).toEqual(['answer', 'ask', 'outcome', 'via']);
    const empty = root([]);
    for (const line of lines) {
      const all = words(line);
      const to = all.indexOf('|');
      if (all[2] !== 'via') expect(all.slice(to), `${line}: the body goes straight to gh, from one run`).toEqual(['|', 'gh', 'issue', 'comment', all[to + 4], '--body-file', '-']);
      const argv = (to < 0 ? all : all.slice(0, to)).slice(2);
      if (argv[0] === 'via') {
        // No transcripts here: the arguments are good if it looked and found no message (1), not refused them (2).
        expect(run([...argv, '--transcripts', empty]).code, line).toBe(1);
        continue;
      }
      const got = run(argv);
      expect(got.code, `${line}\n${got.stderr}`).toBe(0);
      expect(got.stdout.match(/<!-- owner-(ask|answer|outcome) v1 /g), line).toHaveLength(1);
    }
  });

  it("names only the ledger's kinds, each in its own class", () => {
    const rows = skill.split('\n').filter((l) => /^\| T[1-8] \|/.test(l));
    expect(rows.map((r) => r.slice(2, 4))).toEqual(['T3', 'T4', 'T5', 'T6', 'T7', 'T8']);
    for (const row of rows) {
      const cls = row.slice(2, 4);
      let head = '';
      for (const [, k = ''] of row.split('|')[2]!.matchAll(/`([^`]+)`/g)) {
        const kind = k.startsWith(':') ? head + k : k;
        if (kind.includes(':') && !k.startsWith(':')) head = kind.slice(0, kind.indexOf(':'));
        expect(kindClass(kind), `${kind} in the ${cls} row`).toBe(cls);
      }
    }
  });

  it('is in CLAUDE.md; the merge train records its stops and F3, refine-backlog its questions', () => {
    const claude = readFileSync(join(repo, 'CLAUDE.md'), 'utf8');
    expect(claude.includes('every question to the owner goes through `owner-ask`'), 'CLAUDE.md states the rule').toBe(true);
    expect(claude.includes('recommendation first, answerable in one word'), 'CLAUDE.md: recommendation first').toBe(true);
    const train = readFileSync(join(repo, '.claude/skills/merge-train/SKILL.md'), 'utf8');
    expect(/Record each stop that asks the owner to decide or act with `\/owner-ask`/.test(train), 'the train records its stops').toBe(true);
    expect(/traced\s+to a merged PR gets the F3 outcome marker/.test(train), 'the train names F3').toBe(true);
    const refine = readFileSync(join(repo, '.claude/skills/refine-backlog/SKILL.md'), 'utf8');
    expect(/Record every question with `\/owner-ask`\*\* on the item's issue/.test(refine), 'refine-backlog records its questions').toBe(true);
  });
});
