/**
 * Gemeinsame Helfer der Lead-Seiten /anfrage-freischalten und /anfrage-absagen.
 */
import { useEffect } from 'react';

export function goTo(path, view, setView) {
  window.history.pushState({ view }, document.title, path);
  if (typeof setView === 'function') setView(view);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

export function useNoIndex(title) {
  useEffect(() => {
    const previousTitle = document.title;
    const existing = Array.from(document.head.querySelectorAll('meta[name="robots"]'));
    const previous = existing.map((tag) => ({ tag, content: tag.getAttribute('content') }));
    existing.forEach((tag) => tag.remove());
    const robots = document.createElement('meta');
    robots.setAttribute('name', 'robots');
    robots.setAttribute('content', 'noindex,nofollow');
    document.head.appendChild(robots);
    document.title = `${title} | KursNavi`;
    return () => {
      robots.remove();
      previous.forEach(({ tag, content }) => {
        if (content === null) tag.removeAttribute('content');
        else tag.setAttribute('content', content);
        document.head.appendChild(tag);
      });
      document.title = previousTitle;
    };
  }, [title]);
}
