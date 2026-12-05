import { useEffect, useState, type FormEvent } from 'react';
import { AccountMenu, ApiError, BuildVersion, ErrorNote, Spinner, useApi, useHashRoute, usePrewarmRoom, useStacks } from '@stacks/web';
import { manifest } from '../../api/manifest';
import { Phone } from './Phone';
import { Rooms } from './Rooms';
import { SAFETY, Screen } from './Screen';
import { primeSound } from './sound';

/** A desktop (a fine pointer) starts rooms; phones join them. */
const isDesktop = () => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: fine)').matches;

/** Signed out (or signed in without access yet): what Conductor is. */
function Landing() {
  const { signIn, accessNotice } = useStacks();
  return (
    <section className="hero">
      <p className="lead">{manifest.tagline}</p>
      <p>{manifest.description}</p>
      <p className="muted small">Only coordinates leave the phone: never a picture.</p>
      <p className="safety small">{SAFETY}</p>
      {accessNotice === 'access_pending' ? (
        <p role="status">Your request is with the app's admins. You'll get a notification when you're in.</p>
      ) : accessNotice === 'access_denied' ? (
        <p role="status">This account doesn't have access to {manifest.name}.</p>
      ) : (
        <button type="button" className="primary" onClick={() => signIn()}>
          {accessNotice === 'access_required' ? 'Request access' : 'Sign in or request access'}
        </button>
      )}
    </section>
  );
}

/** On a phone, when the QR code won't scan: the 4-character code from the desktop. */
function JoinByCode() {
  const api = useApi();
  const [code, setCode] = useState('');
  const [error, setError] = useState<Error | null>(null);
  async function go(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const { room } = await api.get<{ room: { id: string } }>(`/rooms/by-code/${encodeURIComponent(code.trim())}`);
      window.location.hash = `#/phone/${encodeURIComponent(room.id)}`;
    } catch (err) {
      setError(err instanceof ApiError && err.status === 404 ? new Error('No room with that code.') : (err as Error));
    }
  }
  return (
    <form className="join" onSubmit={go}>
      <label htmlFor="code">On your phone? Enter the code from the desktop</label>
      <div className="row">
        <input id="code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={4} placeholder="K7QX" autoCapitalize="characters" autoComplete="off" spellCheck={false} />
        <button type="submit" disabled={code.trim().length !== 4}>
          Be the camera
        </button>
      </div>
      <ErrorNote error={error} className="error" />
    </form>
  );
}

function Home() {
  const api = useApi();
  const { session } = useStacks();
  const admin = !!session?.canManageAccess;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [desktop] = useState(isDesktop);
  // Start a room's server now, so Start is quick (it takes 30-60 s cold).
  const warm = usePrewarmRoom(desktop && !busy);

  async function start() {
    // The browser lets a page make sound only from a click: make the audio context now.
    primeSound();
    setBusy(true);
    setError(null);
    try {
      const { room } = await api.post<{ room: { id: string } }>('/rooms', { name: 'Conductor' });
      window.location.hash = `#/room/${encodeURIComponent(room.id)}`;
    } catch (err) {
      setError(err as Error);
      setBusy(false);
    }
  }

  return (
    <section className="hero">
      <p className="lead">{manifest.tagline}</p>
      <ol className="how">
        <li>Press Start on this desktop (it also turns the sound on): a QR code appears.</li>
        <li>Scan it with your iPhone and open it in DashyHQ. Allow the camera.</li>
        <li>Prop the phone up in portrait, facing you, about chest high, and step (or sit) back until your raised hands stay in the picture.</li>
        <li>Raise both hands above your head for a second: the music begins. Your hands steer the particles and the sound.</li>
        <li>Sweep an arm to change the chord, hold still to sustain, lower your arms to rest. Step out of view to pause.</li>
      </ol>
      <p className="safety small">{SAFETY}</p>
      <button type="button" className="primary big" disabled={busy} onClick={() => void start()}>
        Start
      </button>
      {desktop && (
        <p className="muted small" role="status">
          {warm.status === 'ready' ? 'Ready.' : warm.status === 'warming' ? 'Getting a room ready…' : warm.status === 'busy' ? 'Every room is busy: Start will wait for one.' : ' '}
        </p>
      )}
      <ErrorNote error={error} className="error" />
      {error instanceof ApiError && error.code === 'TOO_MANY_GAMES' && (
        <p className="small">
          {admin ? (
            <a href="#/rooms">See the running rooms and close one</a>
          ) : (
            'Rooms end on their own after 10 minutes without anyone moving, or ask whoever manages Conductor to close one.'
          )}
        </p>
      )}
      <JoinByCode />
      {admin && (
        <p className="small">
          <a href="#/rooms">Running rooms</a>
        </p>
      )}
    </section>
  );
}

function Routed() {
  const { segments } = useHashRoute();
  const { status, session } = useStacks();
  if (status === 'loading') return <Spinner />;
  const signedIn = status === 'signedIn' && !!session;
  const [page, id, how] = segments;
  if (signedIn && page === 'room' && id) return <Screen key={id} roomId={id} mode={how === 'standing' ? 'full' : how === 'seated' ? 'upper' : undefined} />;
  if (signedIn && page === 'phone' && id) return <Phone key={id} roomId={id} />;
  if (signedIn && page === 'rooms') return <Rooms key={`${session.user.id}:${session.role}`} />;
  if (page === 'autoplay') return <Spinner />;
  return signedIn ? <Home key={`${session.user.id}:${session.role}`} /> : <Landing />;
}

export function App() {
  const { segments } = useHashRoute();
  const wide = segments[0] === 'room';
  useEffect(() => {
    document.title = manifest.name;
  }, []);
  return (
    <div className={`page${wide ? ' wide' : ''}`}>
      <header className="top">
        <a href="#/" className="brand">
          <h1>{manifest.name}</h1>
        </a>
        <AccountMenu className="account" />
      </header>
      <main>
        <Routed />
      </main>
      <footer className="foot muted small">
        {manifest.name} · built on Stacks · <BuildVersion className="build" />
      </footer>
    </div>
  );
}
