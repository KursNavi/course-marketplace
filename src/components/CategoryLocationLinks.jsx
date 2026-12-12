import React, { useMemo } from 'react';
import { MapPin } from 'lucide-react';
import { shouldHandleClientNavigation } from '../lib/navigation';
import { buildCategoryLocationLinks } from '../lib/categoryLocation';

/**
 * Interne Links auf die indexierbaren Kantonsseiten eines Themas
 * (z. B. /courses/kunst/zuerich).
 *
 * Verlinkt wird ausschliesslich, was auch in Sitemap und Prerender steht
 * (gleiche Regel: buildCategoryLocationRoutes). So findet Google über die
 * Startseite, die Bereichsseite und die Kursseiten echte Zielseiten — nie
 * leere oder noindex-Seiten.
 */
export default function CategoryLocationLinks({
  courses,
  topicSlug,
  title,
  subtitle,
  excludePath,
  limit = 12,
  className = '',
  testId = 'category-location-links',
}) {
  const links = useMemo(
    () => buildCategoryLocationLinks(courses, topicSlug)
      .filter((link) => link.path !== excludePath)
      .slice(0, limit),
    [courses, topicSlug, excludePath, limit]
  );

  if (links.length === 0) return null;

  const handleClick = (event, path) => {
    if (!shouldHandleClientNavigation(event)) return;
    event.preventDefault();
    window.scrollTo(0, 0);
    window.history.pushState({ view: 'category-location' }, '', path);
  };

  return (
    <section className={className} aria-label={title} data-testid={testId}>
      {title && <h2 className="text-xl md:text-2xl font-heading font-bold text-dark mb-2">{title}</h2>}
      {subtitle && <p className="text-gray-600 mb-5">{subtitle}</p>}
      <ul className="flex flex-wrap gap-2">
        {links.map((link) => (
          <li key={link.path}>
            <a
              href={link.path}
              onClick={(event) => handleClick(event, link.path)}
              className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:border-primary hover:text-primary transition-colors"
            >
              <MapPin className="h-4 w-4 text-primary" aria-hidden="true" />
              <span>{link.label}</span>
              <span className="text-xs text-gray-400">({link.totalCourses})</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
