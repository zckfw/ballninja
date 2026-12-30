import type { ComponentType } from 'react';

export function isControllerRoute(pathname: string): boolean {
  return pathname === '/c' || pathname === '/c/' || pathname === '/control';
}

let initialRoutePromise: Promise<ComponentType> | null = null;

// Dispara carregamento da rota (e prewarm da sessão no computador) no tick 0 antes do mount React.
export function startInitialRouteLoad(): Promise<ComponentType> {
  if (initialRoutePromise) {
    return initialRoutePromise;
  }
  if (isControllerRoute(window.location.pathname)) {
    initialRoutePromise = import('./ui/ControllerView').then((mod) => mod.ControllerView);
  } else {
    void import('./services/hostRuntime').then((mod) => mod.prewarmHostSession());
    initialRoutePromise = import('./ui/ComputerView').then((mod) => mod.ComputerView);
  }
  return initialRoutePromise;
}

export function reloadRouteView(): Promise<ComponentType> {
  initialRoutePromise = null;
  return startInitialRouteLoad();
}
