import { useEffect, useState } from 'react';

// Chrome and Edge fire this event when the site can be installed.
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    // iOS Safari exposes this flag instead of the media query.
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/**
 * "Install app" button for the admin dashboard. Uses the browser's install
 * prompt when one is available; otherwise it shows how to install manually.
 * Hidden once the app is already running as an installed app.
 */
export function InstallAppButton() {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(() => isStandalone());
  const [showHint, setShowHint] = useState(false);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setDeferred(null);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (installed) return null;

  async function handleClick() {
    if (deferred) {
      await deferred.prompt();
      const choice = await deferred.userChoice;
      if (choice.outcome === 'accepted') setInstalled(true);
      setDeferred(null);
      return;
    }
    setShowHint((v) => !v);
  }

  return (
    <div className="installApp">
      <button type="button" className="btn outline small" onClick={handleClick}>
        ⭳ Install app
      </button>
      {showHint && !deferred && (
        <p className="muted tiny installHint">
          On Chrome or Edge, open the browser menu (⋮) and choose <b>Install app</b>.
          On iPhone Safari, tap <b>Share</b>, then <b>Add to Home Screen</b>.
        </p>
      )}
    </div>
  );
}
