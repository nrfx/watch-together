// iOS can pan the visual viewport as well as shrink it when the keyboard opens.
export function followViewport() {
  const view = window.visualViewport;
  const root = document.documentElement;
  let frame = 0;
  function refresh() {
    frame = 0;
    const height = view?.height ?? window.innerHeight;
    root.style.setProperty('--vvw', (view?.width ?? window.innerWidth) + 'px');
    root.style.setProperty('--vvl', (view?.offsetLeft ?? 0) + 'px');
    root.style.setProperty('--vvh', height + 'px');
    root.style.setProperty('--vvt', (view?.offsetTop ?? 0) + 'px');
    root.toggleAttribute('data-keyboard', window.innerHeight - height > 100 && (view?.scale ?? 1) === 1);
  }
  function queue() {
    if (!frame) frame = requestAnimationFrame(refresh);
  }
  refresh();
  window.addEventListener('resize', queue);
  view?.addEventListener('resize', queue);
  view?.addEventListener('scroll', queue);
  return () => {
    cancelAnimationFrame(frame);
    window.removeEventListener('resize', queue);
    view?.removeEventListener('resize', queue);
    view?.removeEventListener('scroll', queue);
    root.style.removeProperty('--vvw');
    root.style.removeProperty('--vvl');
    root.style.removeProperty('--vvh');
    root.style.removeProperty('--vvt');
    root.removeAttribute('data-keyboard');
  };
}
