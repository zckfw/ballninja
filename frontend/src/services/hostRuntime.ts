import type { Quaternion } from '../core/protocol';
import { defaultCoordinator } from '../lib/doodle-qr/runtime/coordinator';
import { HostTransport, type HostTransportCallbacks, type HostUiState } from './hostSession';

let sharedHost: HostTransport | null = null;
let sharedDisposeTimer: number | null = null;
let bufferedInitialPose: Quaternion | null = null;
let bufferedLatestPose: Quaternion | null = null;
let activeCallbacks: HostTransportCallbacks | null = null;

function createProxyCallbacks(): HostTransportCallbacks {
  return {
    onState: (state: HostUiState) => {
      activeCallbacks?.onState(state);
    },
    onFirstPose: (pose: Quaternion) => {
      bufferedInitialPose = pose;
      bufferedLatestPose = pose;
      activeCallbacks?.onFirstPose(pose);
    },
    onPose: (pose: Quaternion) => {
      bufferedLatestPose = pose;
      activeCallbacks?.onPose(pose);
    },
    onTrigger: (pressed: boolean) => {
      activeCallbacks?.onTrigger?.(pressed);
    },
    onFreeze: () => {
      activeCallbacks?.onFreeze();
    },
  };
}

// Inicia criação da sala e aquecimento do Worker já na carga do módulo raiz (em paralelo com ComputerView).
export function prewarmHostSession(): void {
  defaultCoordinator.warm();
  if (sharedDisposeTimer !== null) {
    window.clearTimeout(sharedDisposeTimer);
    sharedDisposeTimer = null;
  }
  if (sharedHost) {
    return;
  }
  const created = new HostTransport(createProxyCallbacks());
  sharedHost = created;
  void created.start();
}

export function acquireHostSession(callbacks: HostTransportCallbacks): {
  host: HostTransport;
  initialPose: Quaternion | null;
  latestPose: Quaternion | null;
} {
  defaultCoordinator.warm();
  if (sharedDisposeTimer !== null) {
    window.clearTimeout(sharedDisposeTimer);
    sharedDisposeTimer = null;
  }
  activeCallbacks = callbacks;
  if (!sharedHost) {
    const created = new HostTransport(createProxyCallbacks());
    sharedHost = created;
    void created.start();
  } else {
    sharedHost.setCallbacks(createProxyCallbacks());
  }
  return {
    host: sharedHost,
    initialPose: bufferedInitialPose,
    latestPose: bufferedLatestPose,
  };
}

// Em pageshow.persisted (bfcache), o transporte antigo foi descartado em pagehide: cria instância nova.
export function recreateHostSession(callbacks: HostTransportCallbacks): HostTransport {
  if (sharedDisposeTimer !== null) {
    window.clearTimeout(sharedDisposeTimer);
    sharedDisposeTimer = null;
  }
  if (sharedHost) {
    sharedHost.dispose();
    sharedHost = null;
  }
  bufferedInitialPose = null;
  bufferedLatestPose = null;
  activeCallbacks = callbacks;
  defaultCoordinator.warm();
  const created = new HostTransport(createProxyCallbacks());
  sharedHost = created;
  void created.start();
  return created;
}

export function disposeHostImmediately(instance: HostTransport): void {
  if (sharedDisposeTimer !== null) {
    window.clearTimeout(sharedDisposeTimer);
    sharedDisposeTimer = null;
  }
  if (sharedHost === instance) {
    sharedHost = null;
    activeCallbacks = null;
    bufferedInitialPose = null;
    bufferedLatestPose = null;
  }
  instance.dispose();
}

export function releaseHostSession(instance: HostTransport): void {
  if (sharedHost !== instance) {
    return;
  }
  if (sharedDisposeTimer !== null) {
    window.clearTimeout(sharedDisposeTimer);
  }
  sharedDisposeTimer = window.setTimeout(() => {
    sharedDisposeTimer = null;
    if (sharedHost === instance) {
      sharedHost = null;
      activeCallbacks = null;
      bufferedInitialPose = null;
      bufferedLatestPose = null;
      instance.dispose();
    }
  }, 50);
}
