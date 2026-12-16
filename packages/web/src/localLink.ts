/**
 * The phone's end of a local game link (#177): the DashyHQ app serves it over Bluetooth
 * (`native.ble`), the desktop tab hosting the room connects. Lives as long as the room: when the
 * desktop drops and comes back it says hello again with the resume token the host gave it, so a
 * phone with no network never needs the API after joining.
 */
import { bleName, native as defaultNative, readControl, type BleServeEvent, type Native } from '@stacks/native';

/** Where the link stands, for the page to explain. */
export type LocalLinkStatus =
  /** Advertising: waiting for the screen to pick this phone (`name`). */
  | 'waiting'
  /** Connected; seated once `welcome` arrives on the event channel. */
  | 'connected'
  /** The screen dropped (out of range, it reloaded): waiting for it to come back. */
  | 'away'
  /** The host turned the phone away (`detail`: `full`, `seats`, `ended`, `ticket`; a link too small for the game is refused on the screen only). */
  | 'refused'
  /** No link here: a browser, or an app before 1.3.0. */
  | 'unsupported'
  | 'bluetooth_off'
  | 'bluetooth_denied';

export interface LocalLinkEvents {
  /** A whole message from the host (`state`: a snapshot; `event`: welcome, roster, game events, game over). */
  onMessage(ch: 'state' | 'event', data: string): void;
  onStatus(status: LocalLinkStatus, detail?: string): void;
}

export interface LocalLinkOptions {
  /** The room's code: the link advertises `DQ<code>`, which the screen's chooser looks for. */
  roomCode: string;
  /** A join ticket, fresh if the network allows (the first hello carries it). */
  ticket(): Promise<string>;
  events: LocalLinkEvents;
}

export interface LocalLink {
  /** The advertised name (what to pick in the screen's chooser). */
  readonly name: string;
  /** Send a whole message to the host. Dropped unless connected. */
  send(ch: 'state' | 'event', data: string): void;
  stop(): void;
}

export type LocalLinkFactory = (opts: LocalLinkOptions) => LocalLink;

/** How often a link refused Bluetooth permission looks again (the person may allow it in Settings). */
export const LOCAL_PERMISSION_CHECK_MS = 3000;

/** The local link over the DashyHQ app's Bluetooth (`native.ble`). */
export function nativeLocalLink(n: Native = defaultNative): LocalLinkFactory {
  return ({ roomCode, ticket, events }) => {
    const name = bleName(roomCode);
    let resume: string | null = null;
    let connected = false;
    let stopped = false;
    /** Turned away on this connection: the screen's hang-up that follows isn't news. */
    let refused = false;
    /** Whether the last hello on this connection carried the resume token. */
    let saidResume = false;
    const hello = async () => {
      saidResume = !!resume;
      const msg = resume ? { hello: { resume } } : { hello: { ticket: await ticket() } };
      if (connected && !stopped) server.send('control', JSON.stringify(msg));
    };
    const onEvent = (e: BleServeEvent) => {
      if (stopped) return;
      if (e.type === 'state') {
        if (e.state === 'poweredOff') events.onStatus('bluetooth_off');
        else if (e.state === 'unauthorized') events.onStatus('bluetooth_denied');
        else if (e.state === 'unsupported') events.onStatus('unsupported');
        else if (e.state === 'poweredOn' && !connected) events.onStatus('waiting');
      } else if (e.type === 'connected') {
        connected = true;
        refused = false;
        events.onStatus('connected');
        hello().catch(() => {
          // No ticket to say hello with: the hang-up that follows is this, not "away".
          refused = true;
          events.onStatus('refused', 'ticket');
        });
      } else if (e.type === 'disconnected') {
        connected = false;
        if (e.reason !== 'stopped' && !refused) events.onStatus('away', e.reason);
      } else if (e.type === 'message') {
        if (e.ch !== 'control') return events.onMessage(e.ch, e.data);
        const c = readControl(e.data);
        if (!c) return;
        if ('resume' in c && typeof c.resume === 'string') resume = c.resume;
        else if ('refused' in c) {
          // A resume the host no longer honours (the seat was let go, or a new host): next time, a
          // ticket. The resume may have been ours or the host's own (back from a pause), so: held one.
          const hadResume = saidResume || resume !== null;
          if (c.refused === 'ticket') resume = null;
          // The seat behind the resume token is gone: join again with the ticket, same connection.
          if (c.refused === 'ticket' && hadResume) {
            hello().catch(() => {
          // No ticket to say hello with: the hang-up that follows is this, not "away".
          refused = true;
          events.onStatus('refused', 'ticket');
        });
            return;
          }
          refused = true;
          events.onStatus('refused', String(c.refused));
        }
      }
    };
    let server!: ReturnType<Native['ble']['serve']>;
    let retry: ReturnType<typeof setInterval> | undefined;
    const serve = () => {
      server = n.ble.serve({ name, onEvent });
      server.ready.catch((err: { code?: string }) => {
        if (stopped) return;
        if (err?.code !== 'forbidden') return events.onStatus('unsupported', err?.code);
        // `forbidden` is the person's permission, or the app not declaring `bluetooth` (a bug, and
        // nothing the person can fix): only the permission shows in `ble.status`.
        void n.ble.status().then(
          (s) => {
            if (stopped) return;
            if (s.authorization === 'allowed') return events.onStatus('unsupported', 'forbidden');
            events.onStatus('bluetooth_denied', 'forbidden');
            watchPermission();
          },
          () => !stopped && events.onStatus('unsupported', 'forbidden'),
        );
      });
    };
    /** Not allowed yet (the person may allow it in Settings and come back): look again every few seconds, and serve once it is. */
    const watchPermission = () => {
      if (retry) return;
      retry = setInterval(() => {
        if (stopped) return clearInterval(retry);
        void n.ble.status().then(
          (s) => {
            if (stopped || s.authorization !== 'allowed') return;
            clearInterval(retry);
            retry = undefined;
            serve();
          },
          () => {},
        );
      }, LOCAL_PERMISSION_CHECK_MS);
    };
    serve();
    return {
      name,
      send(ch, data) {
        if (connected && !stopped) server.send(ch, data);
      },
      stop() {
        stopped = true;
        clearInterval(retry);
        server.stop();
      },
    };
  };
}
