/**
 * Die EINZIGE Quelle der Wahrheit für die SEO-Daten eines Anbieterprofils.
 *
 * Vor diesem Modul lag die Berechnung (Title, Meta Description, Open Graph,
 * EducationalOrganization/LocalBusiness- und BreadcrumbList-JSON-LD) inline im
 * useEffect von ProviderProfilePage.jsx und war damit erst nach der
 * React-Hydration vorhanden — der erste HTTP-Response enthielt nur die
 * generische SPA-Shell.
 *
 * Die Funktionen sind rein und abhängigkeitsfrei (kein React, kein DOM, kein
 * `import.meta.env`), damit Browser-Bundle und Build-Prerender identisch
 * rechnen. Die Basis-URL wird immer hereingereicht und stammt aus der zentralen
 * Site-Konfiguration — niemals aus `window.location.origin`.
 *
 * Eingabeform ist das öffentliche Profil, wie es `api/provider.js`
 * (`action=profile`) ausliefert. `mapProfileRowToPublicProvider()` bildet eine
 * rohe `profiles`-Zeile auf genau diese Form ab, damit der Prerender dieselbe
 * Datenform sieht wie die hydratisierte Seite.
 */

/** Standard-OG-Bild (relativ zur Site-Basis-URL) — identisch zu ProviderProfilePage. */
export const DEFAULT_OG_IMAGE_PATH = '/og-default.png';

/** Maximale Länge der Meta Description (identisch zur bisherigen Laufzeitlogik). */
const META_DESCRIPTION_MAX = 155;

/**
 * Bezahlte Pakete. Nur sie zeigen (mit veröffentlichtem Profil) externe
 * Kontaktwege — Website, Telefon, Social Links. Ein öffentliches Profil
 * bekommen dagegen ALLE Anbieter mit mindestens einem veröffentlichten Kurs
 * (siehe api/provider.js, action=profile), Basic also ohne externe Links.
 */
export const PAID_PROFILE_TIERS = ['pro', 'premium', 'enterprise'];
/** @deprecated Alter Name — bedeutet «bezahlte Pakete», nicht «öffentlich». */
export const PUBLIC_PROFILE_TIERS = PAID_PROFILE_TIERS;

/** Bezahltes Paket UND veröffentlichtes Profil — identisch zu api/provider.js. */
export function isPaidPublishedProviderRow(row) {
  const tier = String(row?.package_tier || 'basic').toLowerCase();
  return PAID_PROFILE_TIERS.includes(tier) && Boolean(row?.profile_published_at);
}

function normalizeBase(baseUrl) {
  return String(baseUrl || '').replace(/\/$/, '');
}

/**
 * Relativer Pfad eines Anbieterprofils.
 *
 * Bewusst eigener Name statt `buildProviderPath` aus siteConfig.js: dieses
 * Modul muss abhängigkeitsfrei bleiben (siteConfig.js liest `import.meta.env`
 * und ist im Node-Build nicht ladbar).
 */
export function buildProviderProfilePath(slug) {
  return `/anbieter/${slug}`;
}

/**
 * Bildet eine rohe `profiles`-Zeile auf die öffentliche Profilform ab, die
 * api/provider.js ausliefert und ProviderProfilePage konsumiert.
 *
 * Bewusst NUR die für SEO/JSON-LD benötigten Felder: alles andere (Kurse,
 * Entitlements, Kontakt-E-Mail) spielt für den <head> keine Rolle.
 *
 * Externe Kontaktwege (Website, Telefon, Social Links) gibt es — wie in
 * api/provider.js — nur für bezahlte, veröffentlichte Profile. Basic-Profile
 * erscheinen damit auch im prerenderten HTML und im JSON-LD ohne Link nach
 * aussen.
 *
 * @param {object} row - Zeile aus `profiles` bzw. `public_teacher_profiles`
 * @param {object} [options]
 * @param {number} [options.courseCount] - Anzahl veröffentlichter Kurse
 * @returns {object} Öffentliches Profil (Teilmenge)
 */
export function mapProfileRowToPublicProvider(row, { courseCount } = {}) {
  const paid = isPaidPublishedProviderRow(row);
  return {
    id: row?.id,
    name: row?.full_name,
    slug: row?.slug,
    description: row?.bio_text,
    logoUrl: row?.logo_url || null,
    websiteUrl: paid ? (row?.website_url || null) : null,
    phone: paid ? (row?.phone || null) : null,
    location: {
      street: row?.street || null,
      city: row?.city,
      canton: row?.canton,
    },
    socialLinkedin: paid ? (row?.social_linkedin || null) : null,
    socialInstagram: paid ? (row?.social_instagram || null) : null,
    socialFacebook: paid ? (row?.social_facebook || null) : null,
    socialYoutube: paid ? (row?.social_youtube || null) : null,
    publishedAt: row?.profile_published_at || null,
    ...(Number.isFinite(courseCount) ? { courseCount } : {}),
  };
}

/** Region für Title/Description: Kanton, sonst Ort, sonst «der Schweiz». */
export function getProviderRegionLabel(provider) {
  return String(provider?.location?.canton || '').trim()
    || String(provider?.location?.city || '').trim()
    || 'der Schweiz';
}

/**
 * Meta Description eines Anbieterprofils (max. 155 Zeichen inkl. Auslassung).
 * Leere Profile bekommen den bestehenden Fallbacksatz.
 */
export function buildProviderMetaDescription(provider) {
  const raw = String(provider?.description || '').replace(/\s+/g, ' ').trim();
  if (raw.length > META_DESCRIPTION_MAX) {
    return `${raw.substring(0, META_DESCRIPTION_MAX - 3)}...`;
  }
  if (raw) return raw;

  // Ohne Profiltext: eindeutiger Satz mit Region und Kursanzahl statt eines
  // für alle Anbieter gleichen Platzhalters.
  const region = getProviderRegionLabel(provider);
  const count = Number(provider?.courseCount) || 0;
  const offer = count > 1 ? `${count} Kurse und Workshops` : count === 1 ? 'Kurs' : 'Kurse und Workshops';
  return `${provider?.name}: ${offer} in ${region}. Angebote vergleichen und unverbindlich anfragen auf KursNavi.`
    .slice(0, META_DESCRIPTION_MAX);
}

/**
 * Alle head-Metadaten eines Anbieterprofils.
 *
 * @param {object} provider - Öffentliches Profil (siehe mapProfileRowToPublicProvider)
 * @param {string} baseUrl - Absolute Basis-URL (zentrale Konfiguration)
 * @returns {{
 *   path: string, canonicalUrl: string, title: string, description: string,
 *   ogTitle: string, ogDescription: string, ogUrl: string, ogImage: string,
 *   ogType: string
 * }}
 */
export function buildProviderSeo(provider, baseUrl) {
  const base = normalizeBase(baseUrl);
  const path = buildProviderProfilePath(provider?.slug);
  const canonicalUrl = `${base}${path}`;
  const description = buildProviderMetaDescription(provider);
  const title = `${provider?.name} – Kurse & Workshops in ${getProviderRegionLabel(provider)} | KursNavi`;

  return {
    path,
    canonicalUrl,
    title,
    description,
    ogTitle: title,
    ogDescription: description,
    ogUrl: canonicalUrl,
    ogImage: provider?.logoUrl || `${base}${DEFAULT_OG_IMAGE_PATH}`,
    ogType: 'website',
  };
}

/**
 * Strukturierte Daten eines Anbieterprofils.
 *
 * Zwei getrennte Schemas — exakt wie bisher zur Laufzeit:
 *   - EducationalOrganization + LocalBusiness (ein Knoten mit @type-Array)
 *   - BreadcrumbList
 *
 * Optionale Felder werden nur ausgegeben, wenn sie tatsächlich vorhanden sind.
 * Es werden keine Werte erfunden.
 *
 * @param {object} provider
 * @param {string} baseUrl
 * @returns {{organization: object, breadcrumb: object}}
 */
export function buildProviderStructuredData(provider, baseUrl) {
  const base = normalizeBase(baseUrl);
  const canonicalUrl = `${base}${buildProviderProfilePath(provider?.slug)}`;

  const organization = {
    '@context': 'https://schema.org',
    '@type': ['EducationalOrganization', 'LocalBusiness'],
    name: provider?.name,
    url: canonicalUrl,
    description: provider?.description,
    address: {
      '@type': 'PostalAddress',
      ...(provider?.location?.street ? { streetAddress: provider.location.street } : {}),
      addressLocality: provider?.location?.city,
      addressRegion: provider?.location?.canton,
      addressCountry: 'CH',
    },
  };

  if (provider?.logoUrl) organization.logo = provider.logoUrl;
  if (provider?.phone) organization.telephone = provider.phone;
  if (provider?.email) organization.email = provider.email;

  const sameAs = [
    provider?.websiteUrl,
    provider?.socialLinkedin,
    provider?.socialInstagram,
    provider?.socialFacebook,
    provider?.socialYoutube,
  ].filter(Boolean);
  if (sameAs.length > 0) organization.sameAs = sameAs;

  const breadcrumb = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: base },
      { '@type': 'ListItem', position: 2, name: 'Anbieter', item: `${base}/anbieter` },
      { '@type': 'ListItem', position: 3, name: provider?.name, item: canonicalUrl },
    ],
  };

  return { organization, breadcrumb };
}

/** Dieselben Schemas als flache Liste, in der Reihenfolge der Laufzeitausgabe. */
export function buildProviderJsonLdList(provider, baseUrl) {
  const { organization, breadcrumb } = buildProviderStructuredData(provider, baseUrl);
  return [organization, breadcrumb];
}
