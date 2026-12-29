type InstallEvent = Event & { prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }> };

export const install = $state({
  prompt: null as InstallEvent | null,
  standalone: window.matchMedia('(display-mode: standalone)').matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone),
});

// Keep the native prompt available across SPA navigation.
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  install.prompt = event as InstallEvent;
});
window.addEventListener('appinstalled', () => {
  install.prompt = null;
  install.standalone = true;
});
