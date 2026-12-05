/**
 * Running rooms, for people who manage access (`#/rooms`): who started each, who holds its seats,
 * and Close. Rooms come from the platform (`GET /rooms`, `POST /rooms/:id/end`, which only the
 * creator or someone who manages access may call). A seat is let go 20 s after its device drops,
 * so the seats listed are the devices connected now, or within those 20 s.
 */
import { useEffect, useState } from 'react';
import { ErrorNote, Spinner, timeAgo, useApi, useAsync, useStacks } from '@stacks/web';
import { manifest } from '../../api/manifest';

export interface RoomRow {
  id: string;
  code: string;
  name: string;
  status: 'starting' | 'open' | 'ended';
  createdBy: { id: string; name: string };
  createdAt: string;
  maxPlayers: number;
  players: number;
  /** Who holds each seat (from a platform release that lists them; older ones give only `players`). */
  seats?: { name: string; device: string; joinedAt?: string }[];
}

const REFRESH_MS = 10_000;
const DEVICE_LABEL: Record<string, string> = { screen: 'desktop', phone: 'phone' };

export function Rooms() {
  const api = useApi();
  const { session } = useStacks();
  const allowed = !!session?.canManageAccess;
  const rooms = useAsync(() => (allowed ? api.get<{ rooms: RoomRow[] }>('/rooms') : Promise.resolve({ rooms: [] as RoomRow[] })), [allowed]);
  const [asking, setAsking] = useState<string | null>(null);
  const [closing, setClosing] = useState<string | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const { reload } = rooms;

  useEffect(() => {
    if (!allowed) return;
    const id = setInterval(() => void reload(), REFRESH_MS);
    return () => clearInterval(id);
  }, [allowed, reload]);

  if (!allowed) return <p role="alert">Only people who manage access to {manifest.name} can see its running rooms.</p>;

  async function close(id: string) {
    setClosing(id);
    setError(null);
    try {
      await api.post(`/rooms/${encodeURIComponent(id)}/end`, {});
    } catch (err) {
      setError(err as Error);
    } finally {
      setClosing(null);
      setAsking(null);
      await reload();
    }
  }

  const list = rooms.data?.rooms ?? [];
  return (
    <section className="hero rooms" aria-label="Running rooms">
      <div className="row between">
        <h2>Running rooms</h2>
        <button type="button" onClick={() => void reload()} disabled={rooms.loading}>
          Refresh
        </button>
      </div>
      <p className="muted small">
        {manifest.name} runs at most {manifest.gameServer?.maxRooms ?? 4} rooms at once; Start says "Too many games running" past that. A room ends on its own after 10 minutes with no input, an hour in all, or a minute after
        its desktop closes. Closing one here ends it for everyone in it.
      </p>
      {rooms.loading && !rooms.data ? <Spinner /> : <ErrorNote error={rooms.error} className="error" />}
      <ErrorNote error={error} className="error" />
      {rooms.data && !list.length && <p className="muted">No rooms running.</p>}
      <ul className="room-list">
        {list.map((r) => (
          <li key={r.id} aria-label={`Room ${r.code}`}>
            <div>
              <p className="room-title">
                <strong className="code">{r.code}</strong> · {r.status === 'open' ? 'running' : 'starting'} · started by {r.createdBy.name} {timeAgo(r.createdAt)}
              </p>
              <p className="muted small">
                {r.seats
                  ? r.seats.length
                    ? r.seats.map((s) => `${s.name} (${DEVICE_LABEL[s.device] ?? s.device})`).join(', ')
                    : 'Nobody connected'
                  : `${r.players} of ${r.maxPlayers} seats taken`}
              </p>
            </div>
            {asking === r.id ? (
              <div className="row">
                <button type="button" className="danger" disabled={closing === r.id} onClick={() => void close(r.id)}>
                  {closing === r.id ? 'Closing…' : `Close ${r.code} now`}
                </button>
                <button type="button" onClick={() => setAsking(null)}>
                  Keep it
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => setAsking(r.id)}>
                Close
              </button>
            )}
          </li>
        ))}
      </ul>
      <a href="#/">← Back</a>
    </section>
  );
}
