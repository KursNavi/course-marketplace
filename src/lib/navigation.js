export function shouldHandleClientNavigation(event) {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    (!event.currentTarget.target || event.currentTarget.target === '_self')
  );
}

/**
 * Normaler Linkklick → Navigation ohne Neuladen (App.jsx meldet pushState
 * selbst als «locationchange» weiter). Mittelklick, Strg/Cmd-Klick usw.
 * bleiben beim Browser (neuer Tab).
 */
export function navigateInternal(event, path) {
  if (event.defaultPrevented || !shouldHandleClientNavigation(event)) return;
  event.preventDefault();
  window.scrollTo(0, 0);
  window.history.pushState({}, '', path);
}
