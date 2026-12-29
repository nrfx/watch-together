// The same DOM subtree stays mounted in all layouts. In particular we never
// move an iframe between containers or put only the video into native fullscreen.
export class Cinema {
  landscape = $state(false);
  expanded = $state(false);
  #native = $state.raw<HTMLElement | null>(null);
  #dismissed = $state(false);
  #sideChat = $state(true);
  #overlayChat = $state(false);
  #watching: () => boolean;

  constructor(watching: () => boolean) {
    this.#watching = watching;
  }

  get full() {
    return this.expanded || (this.landscape && this.#watching() && !this.#dismissed);
  }

  get overlay() {
    return this.full && this.landscape;
  }

  get chat() {
    return this.overlay ? this.#overlayChat : this.#sideChat;
  }

  toggleChat() {
    if (this.overlay) this.#overlayChat = !this.#overlayChat;
    else this.#sideChat = !this.#sideChat;
  }

  async toggleScreen(container: HTMLElement) {
    if (this.full) {
      this.#dismiss();
      if (document.fullscreenElement === container) await document.exitFullscreen();
      return;
    }
    this.expanded = true;
    if (!document.fullscreenEnabled || !container.requestFullscreen) return;
    try {
      this.#native = container;
      await container.requestFullscreen();
    } catch {
      // Unsupported or denied (e.g. iPhone Safari): retain the fixed CSS layout.
      this.#native = null;
    }
  }

  #dismiss() {
    this.expanded = false;
    this.#dismissed = this.landscape;
    this.#overlayChat = false;
  }

  listen() {
    const media = matchMedia('(orientation: landscape) and (max-height: 540px) and (max-width: 1024px)');
    const rotate = () => {
      this.landscape = media.matches;
      this.#dismissed = false;
      this.#overlayChat = false;
    };
    const screenChanged = () => {
      if (this.#native && document.fullscreenElement !== this.#native) {
        this.#native = null;
        this.#dismiss();
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && this.full && !document.fullscreenElement) this.#dismiss();
    };
    rotate();
    media.addEventListener('change', rotate);
    document.addEventListener('fullscreenchange', screenChanged);
    document.addEventListener('keydown', escape);
    return () => {
      media.removeEventListener('change', rotate);
      document.removeEventListener('fullscreenchange', screenChanged);
      document.removeEventListener('keydown', escape);
    };
  }
}
