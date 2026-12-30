let bootDismissed = false;

export function isBootScreenDismissed(): boolean {
  return bootDismissed || !document.getElementById('boot-screen');
}

export function updateBootCaption(caption: string): void {
  const boot = document.getElementById('boot-screen');
  if (!boot || boot.classList.contains('boot-screen-exiting')) return;
  const el = boot.querySelector('.lobby-loading-caption');
  if (el && el.textContent !== caption) {
    el.textContent = caption;
  }
}

export function dismissBootScreen(): void {
  bootDismissed = true;
  document.getElementById('root')?.removeAttribute('aria-hidden');
  const boot = document.getElementById('boot-screen');
  if (!boot || boot.classList.contains('boot-screen-exiting')) return;

  const finish = () => {
    boot.remove();
  };

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    finish();
    return;
  }

  const timeout = window.setTimeout(finish, 260);
  boot.addEventListener(
    'transitionend',
    (event) => {
      if (event.target !== boot) return;
      window.clearTimeout(timeout);
      finish();
    },
    { once: true },
  );
  boot.classList.add('boot-screen-exiting');
}
