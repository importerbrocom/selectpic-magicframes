import { useCallback, useEffect, useRef, useState } from 'react';
import './App.css';
import { initialAlbums } from './studio/data';
import type {
  Album,
  Screen,
  SelectionType,
  StaffMember,
} from './studio/types';
import { api, apiConfigured, saveAdminToken } from './studio/api';
import { useToast } from './studio/useToast';
import { LoginView } from './studio/LoginView';
import { AdminView } from './studio/AdminView';
import { ClientGate } from './studio/ClientGate';
import { ClientView } from './studio/ClientView';

const ADMIN_EMAIL = 'admin@magicframes.test';
const ADMIN_PASSWORD = 'password';
const STORAGE_KEY = 'magicframes.albums.v1';
const SEEDED_KEY = 'magicframes.albums.seeded.v1';
const STAFF_KEY = 'magicframes.staff.v1';
const USE_API = apiConfigured();

const seedStaff: StaffMember[] = [
  {
    id: 1,
    name: 'Studio Admin',
    email: 'admin@magicframes.test',
    tempPassword: 'password',
    status: 'active',
  },
];

function loadStaff(): StaffMember[] {
  try {
    const raw = localStorage.getItem(STAFF_KEY);
    if (!raw) return seedStaff;
    const stored = JSON.parse(raw) as StaffMember[];
    return Array.isArray(stored) && stored.length ? stored : seedStaff;
  } catch {
    return seedStaff;
  }
}

/** Local album store (fallback when the API isn't configured). */
function loadAlbums(): Album[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const stored = JSON.parse(raw) as Album[];
      if (Array.isArray(stored)) return stored;
    }
    if (localStorage.getItem(SEEDED_KEY)) return [];
    localStorage.setItem(SEEDED_KEY, '1');
    return initialAlbums;
  } catch {
    return initialAlbums;
  }
}

/**
 * Parse a client share link from the URL. Supports the new slug path
 * (/a/<slug>) and the legacy id forms (#client-5, ?client=5).
 */
function parseClientLink(): { slug?: string; id?: number } {
  const pathMatch = location.pathname.match(/\/a\/([a-z0-9-]+)/i);
  if (pathMatch) return { slug: pathMatch[1] };
  const decoded = decodeURIComponent(location.href);
  const hashMatch = decoded.match(/#\/?client-(\d+)/);
  if (hashMatch) return { id: Number(hashMatch[1]) };
  const q = new URLSearchParams(location.search).get('client');
  if (q && /^\d+$/.test(q)) return { id: Number(q) };
  const qs = new URLSearchParams(location.search).get('a');
  if (qs) return { slug: qs };
  return {};
}

const hasClientLink = (() => {
  const l = parseClientLink();
  return l.slug !== undefined || l.id !== undefined;
})();

const GOOGLE_ERRORS: Record<string, string> = {
  cancelled: 'Google sign-in was cancelled.',
  not_configured: 'Google sign-in is not configured on the server yet.',
  not_allowed: 'This Google account is not allowed to open the studio.',
  no_account: 'No studio account exists for this Google email.',
  unverified: 'Google did not confirm this email address.',
};

export default function App() {
  const [albums, setAlbums] = useState<Album[]>(() =>
    USE_API ? [] : loadAlbums(),
  );
  const [staff, setStaff] = useState<StaffMember[]>(loadStaff);

  // Start on the client gate directly if opened via a share link.
  const [screen, setScreen] = useState<Screen>(() =>
    hasClientLink ? 'clientGate' : 'login',
  );
  const [activeAlbumId, setActiveAlbumId] = useState<number>(
    () => parseClientLink().id ?? loadAlbums()[0]?.id ?? initialAlbums[0].id,
  );
  const [loading, setLoading] = useState<boolean>(hasClientLink || USE_API);
  const { message: toast, showToast } = useToast();

  // Persist to localStorage only in local (no-API) mode.
  useEffect(() => {
    if (USE_API) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(albums));
    } catch {
      /* ignore */
    }
  }, [albums]);

  useEffect(() => {
    try {
      localStorage.setItem(STAFF_KEY, JSON.stringify(staff));
    } catch {
      /* ignore */
    }
  }, [staff]);

  const activeAlbum =
    albums.find((a) => a.id === activeAlbumId) ?? null;

  const albumsRef = useRef(albums);
  albumsRef.current = albums;

  // Resolve the album for a client link and open its gate.
  const openClientLink = useCallback(async (link: { slug?: string; id?: number }) => {
    try {
      if (USE_API && link.slug) {
        const album = await api.getAlbumBySlug(link.slug);
        setAlbums((prev) => {
          const rest = prev.filter((a) => a.id !== album.id);
          return [album, ...rest];
        });
        setActiveAlbumId(album.id);
        setScreen('clientGate');
        return;
      }
      if (link.id !== undefined) {
        setActiveAlbumId(link.id);
        setScreen('clientGate');
      }
    } catch {
      showToast('This album link could not be opened.');
      setScreen('clientGate');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  // On mount: load the client album (via link) or the admin album list.
  // Google sign-in returns here with the result in the URL fragment.
  useEffect(() => {
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const googleToken = fragment.get('google_token');
    const googleError = fragment.get('google_error');
    if (!googleToken && !googleError) return;
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    if (googleToken) saveAdminToken(googleToken);
    if (googleError) showToast(GOOGLE_ERRORS[googleError] ?? 'Google sign-in failed. Please try again.');
  }, [showToast]);

  // (existing mount effect follows)
  // On mount: load the client album (via link) or the admin album list.
  useEffect(() => {
    const link = parseClientLink();
    if (link.slug !== undefined || link.id !== undefined) {
      void openClientLink(link);
      return;
    }
    if (USE_API) {
      if (!api.hasAdminToken()) {
        setLoading(false);
        return;
      }
      api
        .me()
        .then(() => api.listAlbums())
        .then((list) => {
          setAlbums(list);
          setScreen('admin');
        })
        .catch(() => {
          /* invalid/expired token: stay on login */
        })
        .finally(() => setLoading(false));
    } else {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleLogin(email: string, password: string) {
    if (USE_API) {
      try {
        await api.login(email, password);
        setAlbums(await api.listAlbums());
        setScreen('admin');
        showToast('Welcome to Magic Frames Studio');
      } catch (e) {
        showToast((e as Error).message);
      }
      return;
    }
    if (email === ADMIN_EMAIL && password === ADMIN_PASSWORD) {
      setScreen('admin');
      showToast('Welcome to Magic Frames Studio');
    } else {
      showToast('Invalid demo credentials. Use admin@magicframes.test / password.');
    }
  }

  async function handleLogout() {
    if (USE_API) {
      await api.logout();
      api.clearAlbumTokens();
      setAlbums([]);
    }
    setScreen('login');
  }

  // Any expired/revoked token sends the user back to the right entry screen.
  useEffect(() => {
    function onUnauthorized() {
      setScreen((s) => (s === 'admin' ? 'login' : s));
    }
    window.addEventListener('mf:unauthorized', onUnauthorized);
    return () => window.removeEventListener('mf:unauthorized', onUnauthorized);
  }, []);

  function openClientGate(id: number) {
    setActiveAlbumId(id);
    setScreen('clientGate');
  }

  function handleCreateAlbum(data: Omit<Album, 'id'>): number {
    const tempId = Math.max(0, ...albums.map((a) => a.id)) + 1;
    if (USE_API) {
      api
        .createAlbum(data)
        .then((created) => {
          setAlbums((prev) => [created, ...prev]);
          setActiveAlbumId(created.id);
        })
        .catch((e: Error) => showToast(e.message));
      return tempId;
    }
    const album: Album = { ...data, id: tempId };
    setAlbums((prev) => [album, ...prev]);
    setActiveAlbumId(tempId);
    return tempId;
  }

  function handleUpdateAlbum(id: number, patch: Partial<Album>) {
    setAlbums((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
    if (USE_API) {
      api.updateAlbum(id, patch).catch((e: Error) => showToast(e.message));
    }
  }

  function handleDeleteAlbum(id: number) {
    setAlbums((prev) => prev.filter((a) => a.id !== id));
    if (USE_API) {
      api.deleteAlbum(id).catch((e: Error) => showToast(e.message));
    }
  }

  /** Pull an album's selections from the server (admin detail view). */
  function handleLoadSelections(id: number) {
    if (!USE_API) return;
    api
      .getSelections(id)
      .then((selections) => {
        setAlbums((prev) =>
          prev.map((a) => (a.id === id ? { ...a, selections } : a)),
        );
      })
      .catch(() => {
        /* ignore — counts just stay as-is */
      });
  }

  function handleAddStaff(data: Omit<StaffMember, 'id' | 'status'>): boolean {
    const email = data.email.trim().toLowerCase();
    if (staff.some((s) => s.email.toLowerCase() === email)) return false;
    const id = Math.max(0, ...staff.map((s) => s.id)) + 1;
    setStaff((prev) => [
      ...prev,
      {
        id,
        name: data.name.trim(),
        email: data.email.trim(),
        tempPassword: data.tempPassword,
        status: 'active',
      },
    ]);
    return true;
  }

  function handleUpdateStaff(id: number, patch: Partial<StaffMember>) {
    setStaff((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }

  function handleDeleteStaff(id: number) {
    setStaff((prev) => prev.filter((s) => s.id !== id));
  }

  async function handleClientUnlock(password: string): Promise<string | null> {
    if (!activeAlbum) return 'This album is not available.';
    if (USE_API && activeAlbum.slug) {
      try {
        const full = await api.unlockAlbum(activeAlbum.slug, password);
        setAlbums((prev) => prev.map((a) => (a.id === full.id ? { ...a, ...full } : a)));
        setScreen('client');
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    }
    if (password.trim() === (activeAlbum.password ?? '').trim()) {
      setScreen('client');
      return null;
    }
    return 'That password does not match this private album. Please try again.';
  }

  function handleMark(photoId: string, type: SelectionType) {
    if (!activeAlbum || activeAlbum.locked) return;
    const albumId = activeAlbum.id;
    let nextChoice: SelectionType | null = type;
    setAlbums((prev) =>
      prev.map((a) => {
        if (a.id !== albumId) return a;
        const selections = { ...a.selections };
        if (selections[photoId] === type) {
          delete selections[photoId];
          nextChoice = null;
        } else {
          selections[photoId] = type;
        }
        return { ...a, selections };
      }),
    );
    if (USE_API) {
      // The backend toggles: calling with the same choice removes it. We always
      // send the clicked choice, which matches the toggle semantics.
      api.saveSelection(albumId, photoId, type).catch((e: Error) => {
        showToast(e.message);
        api
          .getSelections(albumId)
          .then((selections) =>
            setAlbums((prev) =>
              prev.map((a) => (a.id === albumId ? { ...a, selections } : a)),
            ),
          )
          .catch(() => {});
      });
    }
    void nextChoice;
  }

  function handleSubmitSelections() {
    if (!activeAlbum) return;
    const id = activeAlbum.id;
    const patch = { locked: true, status: 'Selections submitted' as const };
    if (USE_API) {
      api
        .submitAlbum(id)
        .then(() =>
          setAlbums((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a))),
        )
        .catch((e: Error) => showToast(e.message));
    } else {
      handleUpdateAlbum(id, patch);
    }
    showToast('Final selections submitted and locked.');
  }

  if (loading) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'grid',
          placeItems: 'center',
          background: '#090a08',
          color: '#c9c2b8',
          fontFamily: 'Montserrat, sans-serif',
        }}
      >
        Loading…
      </div>
    );
  }

  return (
    <>
      {screen === 'login' && (
        <LoginView onLogin={handleLogin} showToast={showToast} />
      )}

      {screen === 'admin' && (
        <AdminView
          albums={albums}
          staff={staff}
          onCreateAlbum={handleCreateAlbum}
          onUpdateAlbum={handleUpdateAlbum}
          onDeleteAlbum={handleDeleteAlbum}
          onLoadSelections={handleLoadSelections}
          onAddStaff={handleAddStaff}
          onUpdateStaff={handleUpdateStaff}
          onDeleteStaff={handleDeleteStaff}
          onOpenClientGate={openClientGate}
          onLogout={() => void handleLogout()}
          showToast={showToast}
        />
      )}

      {screen === 'clientGate' &&
        (activeAlbum ? (
          <ClientGate album={activeAlbum} onUnlock={handleClientUnlock} />
        ) : (
          <div
            style={{
              minHeight: '100vh',
              display: 'grid',
              placeItems: 'center',
              background: '#090a08',
              color: '#c9c2b8',
              padding: 24,
              textAlign: 'center',
            }}
          >
            This album link is invalid or the album is no longer available.
          </div>
        ))}

      {screen === 'client' && activeAlbum && (
        <ClientView
          album={activeAlbum}
          onMark={handleMark}
          onSubmit={handleSubmitSelections}
          showToast={showToast}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </>
  );
}
