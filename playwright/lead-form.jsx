/* global window, document, URLSearchParams */
import React from 'react';
import ReactDOM from 'react-dom/client';
import '../src/index.css';
import DetailView from '../src/components/DetailView.jsx';
import { supabase } from '../src/lib/supabase';

// Jede Supabase-Abfrage liefert leer zurück — das Formular braucht keine Daten.
const emptyResult = { data: [], error: null, count: 0 };
const makeBuilder = () => {
  const builder = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'then') return (resolve, reject) => Promise.resolve(emptyResult).then(resolve, reject);
      if (prop === 'single' || prop === 'maybeSingle') return () => Promise.resolve({ data: null, error: null });
      return () => builder;
    },
  });
  return builder;
};
supabase.from = () => makeBuilder();
supabase.rpc = () => Promise.resolve({ data: [], error: null });

// Einwilligung erteilt, damit Tracking-Ereignisse im dataLayer landen.
// Mit ?consent_later startet die Seite ohne Einwilligung (Cookie-Banner offen).
const consentLater = new URLSearchParams(window.location.search).has('consent_later');
window.Cookiebot = { consent: { statistics: !consentLater, marketing: false } };
window.__gtagCalls = [];
window.gtag = (...args) => window.__gtagCalls.push(args);

// Standard: einmaliger Kunst-Workshop (Teamevent-Häkchen sichtbar).
// Mit ?course=kinder ein Kinderkurs (Häkchen ausgeblendet).
const kinderCourse = new URLSearchParams(window.location.search).get('course') === 'kinder';

const course = {
  id: 4242,
  title: 'Schmuckkurs Silberring',
  booking_type: 'lead',
  instructor_name: 'Atelier Silber',
  canton: 'Bern',
  category_type: kinderCourse ? 'kinder' : 'privat',
  category_area: kinderCourse ? 'kreativitaet' : 'kunst',
  privat_kursart: kinderCourse ? null : 'workshop_event',
  description: 'Einen eigenen Silberring schmieden.',
  base_price: 12000,
  price: 120,
  course_events: [],
  image_url: '',
};

ReactDOM.createRoot(document.getElementById('root')).render(
  <DetailView
    course={course}
    courses={[course]}
    setView={() => {}}
    t={(key) => key}
    setSelectedTeacher={() => {}}
    user={null}
    setUser={() => {}}
    savedCourseIds={[]}
    onToggleSaveCourse={() => {}}
    showNotification={() => {}}
    refreshBookings={() => {}}
  />
);
