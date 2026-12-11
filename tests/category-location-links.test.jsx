import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import CategoryLocationLinks from '../src/components/CategoryLocationLinks';

function kunstCourse(id, canton) {
  return {
    id,
    title: `Workshop ${id}`,
    status: 'published',
    canton,
    category_type: 'privat',
    category_area: 'kunst',
    all_categories: [{ is_primary: true, category_type: 'privat', category_area: 'kunst', category_area_label: 'Kunst & Kreativität' }],
  };
}

const COURSES = [
  kunstCourse(1, 'Zürich'), kunstCourse(2, 'Zürich'),
  kunstCourse(3, 'Basel-Stadt'), kunstCourse(4, 'Basel-Stadt'),
  kunstCourse(5, 'Uri'),
];

describe('CategoryLocationLinks — interne Links auf Kreativ-Kantonsseiten', () => {
  it('verlinkt echte, crawlbare <a href> nur auf indexierbare Kantonsseiten', () => {
    render(<CategoryLocationLinks courses={COURSES} topicSlug="kunst" title="Kreativ- & Kunst-Workshops in deiner Region" />);

    const zuerich = screen.getByRole('link', { name: /Kreativ- & Kunst-Workshops in Zürich/ });
    expect(zuerich).toHaveAttribute('href', '/courses/kunst/zuerich');
    expect(screen.getByRole('link', { name: /in Basel-Stadt/ })).toHaveAttribute('href', '/courses/kunst/basel-stadt');
    // Uri hat nur einen Kurs → noindex-Seite → wird nicht verlinkt.
    expect(screen.queryByRole('link', { name: /in Uri/ })).toBeNull();
  });

  it('blendet die aktuelle Seite aus und rendert ohne Ziele nichts', () => {
    const { rerender, container } = render(
      <CategoryLocationLinks courses={COURSES} topicSlug="kunst" excludePath="/courses/kunst/zuerich" />
    );
    expect(screen.queryByRole('link', { name: /in Zürich/ })).toBeNull();

    rerender(<CategoryLocationLinks courses={[kunstCourse(9, 'Uri')]} topicSlug="kunst" />);
    expect(container).toBeEmptyDOMElement();
  });
});
