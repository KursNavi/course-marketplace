/**
 * Zählung der Kurs-Aufrufe (course_views).
 *
 * Befund (11.12.2026): course_views hatte rund 815'000 Zeilen. Ursache war vor
 * allem die Suche, die für JEDE angezeigte Kurskarte eine "impression"-Zeile
 * schrieb — ohne Bot-Filter und bei jedem Neuladen von vorn.
 *
 * Neu wird nur auf echten Kursdetailseiten gezählt, ohne Bots und höchstens
 * einmal pro Kurs und Browser-Sitzung.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  COURSE_VIEW_SESSION_KEY,
  isCourseDetailPath,
  isLikelyBot,
  shouldCountCourseDetailView,
  __resetCourseViewTrackingForTests,
} from '../src/lib/courseViewTracking.js';

const HUMAN = {
  webdriver: false,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
};
const DETAIL_PATH = '/courses/yoga/zuerich/123-yoga-fuer-anfaenger';

beforeEach(() => {
  window.sessionStorage.clear();
  __resetCourseViewTrackingForTests();
});

describe('isCourseDetailPath', () => {
  it('erkennt Kursdetailseiten', () => {
    expect(isCourseDetailPath(DETAIL_PATH)).toBe(true);
    expect(isCourseDetailPath('/course/123')).toBe(true);
  });

  it('lehnt Suche, Startseite und Anbieterseiten ab', () => {
    expect(isCourseDetailPath('/search')).toBe(false);
    expect(isCourseDetailPath('/')).toBe(false);
    expect(isCourseDetailPath('/anbieter/test')).toBe(false);
    expect(isCourseDetailPath('/courses')).toBe(false);
  });
});

describe('isLikelyBot', () => {
  it('lässt normale Browser durch', () => {
    expect(isLikelyBot(HUMAN)).toBe(false);
    expect(isLikelyBot({ userAgent: 'Mozilla/5.0 (Linux; Android 13; CUBOT P80) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36' })).toBe(false);
  });

  it('erkennt automatisierte Browser über navigator.webdriver', () => {
    expect(isLikelyBot({ ...HUMAN, webdriver: true })).toBe(true);
  });

  it.each([
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0 Safari/537.36',
    'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.0)',
    'Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0 Mobile Safari/537.36 Chrome-Lighthouse',
    'facebookexternalhit/1.1',
    'python-requests/2.31.0',
    '',
  ])('erkennt Bot/Crawler: %s', (userAgent) => {
    expect(isLikelyBot({ userAgent })).toBe(true);
  });
});

describe('shouldCountCourseDetailView', () => {
  it('zählt einen Kurs nur einmal pro Sitzung', () => {
    expect(shouldCountCourseDetailView(123, { pathname: DETAIL_PATH, nav: HUMAN })).toBe(true);
    expect(shouldCountCourseDetailView(123, { pathname: DETAIL_PATH, nav: HUMAN })).toBe(false);
    expect(shouldCountCourseDetailView(456, { pathname: DETAIL_PATH, nav: HUMAN })).toBe(true);
  });

  it('übersteht ein Neuladen der Seite (sessionStorage bleibt erhalten)', () => {
    expect(shouldCountCourseDetailView(123, { pathname: DETAIL_PATH, nav: HUMAN })).toBe(true);
    __resetCourseViewTrackingForTests(); // simuliert Neuladen: Arbeitsspeicher leer
    expect(shouldCountCourseDetailView(123, { pathname: DETAIL_PATH, nav: HUMAN })).toBe(false);
  });

  it('nutzt genau einen sessionStorage-Eintrag, keinen pro Kurs', () => {
    shouldCountCourseDetailView(1, { pathname: DETAIL_PATH, nav: HUMAN });
    shouldCountCourseDetailView(2, { pathname: DETAIL_PATH, nav: HUMAN });
    shouldCountCourseDetailView(3, { pathname: DETAIL_PATH, nav: HUMAN });

    expect(Object.keys(window.sessionStorage)).toEqual([COURSE_VIEW_SESSION_KEY]);
    expect(JSON.parse(window.sessionStorage.getItem(COURSE_VIEW_SESSION_KEY))).toEqual(['1', '2', '3']);
  });

  it('zählt nicht ausserhalb von Kursdetailseiten', () => {
    expect(shouldCountCourseDetailView(123, { pathname: '/search', nav: HUMAN })).toBe(false);
    expect(Object.keys(window.sessionStorage)).toEqual([]);
  });

  it('zählt keine Bots und legt für sie nichts im Browser-Speicher an', () => {
    expect(shouldCountCourseDetailView(123, { pathname: DETAIL_PATH, nav: { userAgent: 'Googlebot/2.1' } })).toBe(false);
    expect(shouldCountCourseDetailView(123, { pathname: DETAIL_PATH, nav: { ...HUMAN, webdriver: true } })).toBe(false);
    expect(Object.keys(window.sessionStorage)).toEqual([]);
  });
});
