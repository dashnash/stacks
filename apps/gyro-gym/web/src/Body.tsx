import { useEffect, useRef, useState } from 'react';
import { isTracked, native, NativeError, type BodyFrame, type BodyStats } from '@stacks/native';
import { BodyRunLog, clock, type RunSetup } from './body/log';
import { drawBody, type Show } from './body/draw';
import { useTicker } from './motion/useMotion';

/** What to tell the person when tracking can't start, or stops. */
export function bodyProblem(err: { code?: string; message?: string }): string {
  if (err.code === 'unsupported') {
    return native.available ? 'This DashyHQ is too old for body tracking. Update DashyHQ (1.2.0 or newer).' : 'Body tracking needs the DashyHQ app on an iPhone. Open Gyro Gym there.';
  }
  if (err.code === 'forbidden' && /camera/i.test(err.message ?? '')) return 'Camera access is off. Turn on Camera for DashyHQ in Settings, then start again.';
  if (err.code === 'forbidden') return `DashyHQ didn't let Gyro Gym track your body${err.message ? ` (“${err.message}”)` : ''}.`;
  if (err.code === 'cancelled') return 'Stopped from the phone. Start again when you are ready.';
  return `Body tracking stopped${err.message ? `: ${err.message}` : ''}.`;
}

const ms = (v: number | null | undefined) => (v === null || v === undefined ? '-' : `${Math.round(v)}`);

/**
 * The Body panel (#179): a test bench for `native.body`. It draws the live skeleton and outline
 * (mirrored, like a mirror), the app's stats and the page's own frame count, and keeps a run log
 * to Copy for the issue. In the demo, `fakeBody` stands in for the phone.
 */
export function Body() {
  const [setup, setSetup] = useState<RunSetup>({
    mode: 'upper',
    outline: true,
    preview: 'inset',
  });
  const [show, setShow] = useState<Show>('both');
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef<{ frame: BodyFrame; tracked: boolean } | null>(null);
  const log = useRef<BodyRunLog | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const app = useRef<{ version: string; build: string } | null>(null);
  const showRef = useRef(show);
  showRef.current = show;
  useTicker(250);

  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  const halt = () => {
    stop.current?.();
    stop.current = null;
    setRunning(false);
    void native.screen.keepAwake(false).catch(() => {});
  };

  const begin = async (s: RunSetup) => {
    halt();
    setProblem(null);
    setCopied(false);
    if (!native.body.available) return setProblem(bodyProblem({ code: 'unsupported' }));
    if ((await native.body.requestPermission()) === 'denied') return setProblem(bodyProblem({ code: 'forbidden', message: 'Camera access is off' }));
    try {
      app.current = await native.call('app.info');
    } catch {
      app.current = null;
    }
    const run = new BodyRunLog(s, now());
    log.current = run;
    latest.current = null;
    void native.screen.keepAwake(true).catch(() => {});
    const handle = native.body.start(
      {
        ...s,
        onStats: (st: BodyStats) => run.stats(st, now()),
        onError: (e: NativeError) => {
          setProblem(bodyProblem(e));
          stop.current = null;
          setRunning(false);
        },
      },
      (frame) => {
        const tracked = isTracked(frame, s.mode);
        run.frame(frame, tracked, now());
        latest.current = { frame, tracked };
      },
    );
    stop.current = handle;
    setRunning(true);
    handle.ready.catch(() => {}); // onError explains it
  };

  // Changing a setting while running starts again with it.
  const change = (next: Partial<RunSetup>) => {
    const s = { ...setup, ...next };
    setSetup(s);
    if (running) void begin(s);
  };

  useEffect(() => () => halt(), []);

  useEffect(() => {
    let id = 0;
    const paint = () => {
      const ctx = canvas.current?.getContext?.('2d');
      if (ctx) drawBody(ctx, latest.current?.frame ?? null, showRef.current, latest.current?.tracked ?? false);
      id = requestAnimationFrame(paint);
    };
    id = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(id);
  }, []);

  const t = now();
  const run = log.current;
  const st = run?.last ?? null;
  const cur = latest.current;
  const lost = running && cur && !cur.tracked;
  const fake = native.platform === 'fake';
  const thermal = run?.thermalPath ?? [];

  const copy = async () => {
    if (!run) return;
    try {
      await navigator.clipboard.writeText(run.text(now(), app.current));
      setCopied(true);
    } catch {
      setProblem("Couldn't copy: select the text below instead.");
    }
  };

  return (
    <section className="body-panel" aria-label="Body">
      <div className="bar">
        <span className={`chip chip-${native.body.available ? (fake ? 'fake' : 'native') : 'none'}`} data-testid="body-source">
          {native.body.available ? (fake ? 'Fake' : 'Native') : 'None'}
        </span>
        {running ? (
          <button type="button" className="primary" onClick={halt}>
            Stop
          </button>
        ) : (
          <button type="button" className="primary" onClick={() => void begin(setup)}>
            Start
          </button>
        )}
        {running && run && (
          <span className="muted small" data-testid="elapsed">
            {clock(run.elapsed(t))}
          </span>
        )}
      </div>

      <div className="rates" role="group" aria-label="Body">
        {(['upper', 'full'] as const).map((m) => (
          <button key={m} type="button" aria-pressed={setup.mode === m} onClick={() => change({ mode: m })}>
            {m === 'upper' ? 'Upper body (seated)' : 'Full body (standing)'}
          </button>
        ))}
      </div>
      <div className="rates" role="group" aria-label="Options">
        <button type="button" aria-pressed={setup.outline} onClick={() => change({ outline: !setup.outline })}>
          Outline {setup.outline ? 'on' : 'off'}
        </button>
        <button type="button" aria-pressed={setup.preview === 'full'} onClick={() => change({ preview: setup.preview === 'full' ? 'inset' : 'full' })}>
          Phone preview: {setup.preview === 'full' ? 'full screen' : 'inset'}
        </button>
      </div>
      <div className="rates" role="group" aria-label="Draw">
        {(['skeleton', 'outline', 'both'] as const).map((s) => (
          <button key={s} type="button" aria-pressed={show === s} onClick={() => setShow(s)}>
            {s === 'both' ? 'Both' : s === 'skeleton' ? 'Skeleton' : 'Outline'}
          </button>
        ))}
      </div>

      {problem && (
        <p role="alert" className="ask">
          {problem}
        </p>
      )}

      <div className="body-view">
        <canvas ref={canvas} width={270} height={480} className="body-canvas" data-body-canvas aria-label="Your tracked body, as in a mirror" />
        {lost && <p className="body-lost">Can't see you</p>}
        {running && cur && cur.frame.people > 1 && <p className="body-people">{cur.frame.people} people in view: following the biggest</p>}
      </div>
      {fake && <p className="muted small">Demo: keys 1-6 pick a pose, drag the picture or use the arrow keys to move, H heats the pretend phone.</p>}

      <div className="readouts body-stats">
        <div className="readout">
          <dl>
            <div>
              <dt>To the page</dt>
              <dd data-testid="page-rate">{run && running ? `${run.rate(t)}/s` : '-'}</dd>
            </div>
            <div>
              <dt>Processed</dt>
              <dd>{st ? `${st.processed}/s` : '-'}</dd>
            </div>
            <div>
              <dt>Tracked</dt>
              <dd data-testid="tracked">{st ? `${st.tracked}/s` : '-'}</dd>
            </div>
            <div>
              <dt>Captured</dt>
              <dd>{st ? `${st.captured}/s` : '-'}</dd>
            </div>
          </dl>
        </div>
        <div className="readout">
          <dl>
            <div>
              <dt>Latency</dt>
              <dd>{st ? `${ms(st.latency.p50)}/${ms(st.latency.p95)} ms` : '-'}</dd>
            </div>
            <div>
              <dt>Vision</dt>
              <dd>{st ? `${ms(st.vision.p50)}/${ms(st.vision.p95)} ms` : '-'}</dd>
            </div>
            <div>
              <dt>Drops</dt>
              <dd>{st ? `${Object.values(st.drops).reduce((a, b) => a + b, 0)}` : '-'}</dd>
            </div>
            <div>
              <dt>State</dt>
              <dd>{st?.state ?? '-'}</dd>
            </div>
          </dl>
        </div>
        <div className="readout">
          <dl>
            <div>
              <dt>Thermal</dt>
              <dd data-testid="thermal">{st?.thermal ?? '-'}</dd>
            </div>
            <div>
              <dt>Level</dt>
              <dd data-testid="level">{st ? `${st.level}` : '-'}</dd>
            </div>
            <div>
              <dt>Rate</dt>
              <dd>{st ? `${st.hz}/s` : '-'}</dd>
            </div>
            <div>
              <dt>Outline</dt>
              <dd data-testid="outline-on">{st ? (st.outline ? 'on' : 'off') : '-'}</dd>
            </div>
          </dl>
        </div>
      </div>

      {run && (
        <div className="kit-group">
          <h3>Run log</h3>
          <p className="small">
            Thermal: {thermal.map((x) => `${clock(x.t)} ${x.state}`).join(', ') || '-'} · Latency to the page p50/p95 {ms(run.latency().p50)}/{ms(run.latency().p95)} ms
          </p>
          <button type="button" className="ghost" onClick={() => void copy()}>
            {copied ? 'Copied' : 'Copy the run log'}
          </button>
          <pre className="body-log small" data-testid="run-log">
            {run.text(t, app.current)}
          </pre>
        </div>
      )}
    </section>
  );
}
