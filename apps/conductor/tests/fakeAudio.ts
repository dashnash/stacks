/** A recording stand-in for Web Audio (jsdom has none): every node and every scheduled change. */
export class FakeParam {
  calls: [string, number, number, number?][] = [];
  constructor(public value = 0) {}
  setTargetAtTime(v: number, t: number, tau: number) {
    this.calls.push(['target', v, t, tau]);
    this.value = v;
    return this;
  }
  setValueAtTime(v: number, t: number) {
    this.calls.push(['set', v, t]);
    this.value = v;
    return this;
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.calls.push(['ramp', v, t]);
    this.value = v;
    return this;
  }
  /** The last target set, and its time constant. */
  get last() {
    return this.calls.at(-1);
  }
}

export class FakeNode {
  out: FakeNode[] = [];
  started: number | null = null;
  stopped: number | null = null;
  type = '';
  buffer: unknown = null;
  constructor(
    public kind: string,
    public ctx: FakeAudioContext,
  ) {
    ctx.nodes.push(this);
  }
  connect(n: FakeNode) {
    this.out.push(n);
    return n;
  }
  start(t = 0) {
    this.started = t;
  }
  stop(t = 0) {
    this.stopped = t;
  }
  disconnect() {
    this.out = [];
  }
  gain = new FakeParam(1);
  frequency = new FakeParam(440);
  detune = new FakeParam(0);
  pan = new FakeParam(0);
  threshold = new FakeParam(-24);
  ratio = new FakeParam(12);
  knee = new FakeParam(30);
  attack = new FakeParam(0.003);
  release = new FakeParam(0.25);
}

export class FakeAudioContext {
  nodes: FakeNode[] = [];
  currentTime = 0;
  sampleRate = 48000;
  baseLatency: number | undefined = 0.01;
  outputLatency: number | undefined = 0.03;
  state: string = 'running';
  onstatechange: (() => void) | null = null;
  destination = { kind: 'destination' } as unknown as FakeNode;
  resumed = 0;
  closed = false;
  createGain = () => new FakeNode('gain', this);
  createOscillator = () => new FakeNode('osc', this);
  createBiquadFilter = () => new FakeNode('filter', this);
  createStereoPanner = () => new FakeNode('pan', this);
  createConvolver = () => new FakeNode('convolver', this);
  createDynamicsCompressor = () => new FakeNode('compressor', this);
  createBuffer = (ch: number, len: number) => ({ getChannelData: () => new Float32Array(len), numberOfChannels: ch });
  async resume() {
    this.resumed++;
    this.state = 'running';
  }
  async close() {
    this.closed = true;
    this.state = 'closed';
  }
  of(kind: string) {
    return this.nodes.filter((n) => n.kind === kind);
  }
}
