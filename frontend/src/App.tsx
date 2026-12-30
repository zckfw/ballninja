import { type ComponentType, useEffect, useState } from 'react';
import { isControllerRoute, reloadRouteView, startInitialRouteLoad } from './routes';
import { dismissBootScreen } from './ui/dismissBootScreen';

export function App() {
  const [View, setView] = useState<ComponentType | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    startInitialRouteLoad()
      .then((view) => {
        if (active) setView(() => view);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (failed) {
      dismissBootScreen();
    }
  }, [failed]);

  const handleRetry = () => {
    setFailed(false);
    void reloadRouteView()
      .then((view) => setView(() => view))
      .catch(() => setFailed(true));
  };

  if (failed) {
    return (
      <main className="viewport viewport-lobby">
        <section className="apple-card apple-card-mobile" role="alert">
          <div className="card-header">
            <h1 className="card-title">Couldn't load the game.</h1>
            <p className="card-body">Check your connection and try again.</p>
          </div>
          <div className="card-actions card-actions-single">
            <button className="btn" type="button" onClick={handleRetry}>
              Try again
            </button>
          </div>
        </section>
      </main>
    );
  }

  if (View) return <View />;

  // Enquanto o chunk inicial carrega, #boot-screen cobre o viewport sem duplicar o loading.
  return isControllerRoute(window.location.pathname) ? null : (
    <main className="viewport viewport-lobby" aria-hidden="true" />
  );
}
