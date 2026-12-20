import { createClient } from '@supabase/supabase-js';
import { safeCompareSecret } from './_lib/lead-message-crypto.js';
import { isCourseAssistRateLimited, runCourseAssist, validateCourseAssistInput } from './_lib/course-assist.js';
import { isKursInABoxServerEnabled, runBoxCourseAssist, validateBoxAssistInput } from './_lib/box-course-assist.js';

// Bezahlte Pakete. Nur diese erhalten ein hervorgehobenes Profil mit
// klickbaren externen Links (Website, E-Mail, Telefon, Social Media).
const PAID_TIERS = ['pro', 'premium', 'enterprise'];

// Supabase liefert pro Abfrage hoechstens 1000 Zeilen. Kurslisten fuer die
// Anbietersuche werden deshalb seitenweise geladen.
const COURSE_PAGE_SIZE = 1000;

async function fetchAllRows(buildQuery) {
  const rows = [];
  for (let from = 0; ; from += COURSE_PAGE_SIZE) {
    const { data, error } = await buildQuery().range(from, from + COURSE_PAGE_SIZE - 1);
    if (error) throw error;
    const page = data || [];
    rows.push(...page);
    if (page.length < COURSE_PAGE_SIZE) return rows;
  }
}

/**
 * Gilt ein Anbieter als bezahlter Anbieter mit veroeffentlichtem Profil?
 * Nur dann gibt es Hervorhebung und externe Links.
 */
function isPaidPublishedProfile(profile) {
  const tier = String(profile?.package_tier || 'basic').toLowerCase();
  return PAID_TIERS.includes(tier) && Boolean(profile?.profile_published_at);
}

const LEGACY_CATEGORY_TYPE_MAP = {
  beruflich: 'professionell',
  privat_hobby: 'privat',
  kinder_jugend: 'kinder'
};

function normalizeCategoryType(value) {
  if (!value) return value ?? null;
  const normalized = String(value).trim().toLowerCase();
  return LEGACY_CATEGORY_TYPE_MAP[normalized] || normalized;
}

function buildSyntheticCategories(course) {
  if (!course || Array.isArray(course.all_categories) && course.all_categories.length > 0) {
    return Array.isArray(course?.all_categories) ? course.all_categories : [];
  }

  if (!course.category_type && !course.category_area && !course.category_specialty && !course.category_focus) {
    return [];
  }

  return [{
    category_type: normalizeCategoryType(course.category_type) || null,
    category_type_label: course.category_type_label || null,
    category_area: course.category_area || course.primary_category || null,
    category_area_label: course.category_area_label || null,
    category_specialty: course.category_specialty || null,
    category_specialty_label: course.category_specialty_label || course.category_specialty || null,
    category_focus: course.category_focus || null,
    category_focus_label: course.category_focus_label || course.category_focus || null,
    is_primary: true
  }];
}

function mapCourseCategories(categoriesData = []) {
  return (categoriesData || []).map((cat) => ({
    course_id: cat.course_id,
    category_type: cat.level1_slug,
    category_type_label: cat.level1_label_de,
    category_area: cat.level2_slug,
    category_area_label: cat.level2_label_de,
    category_specialty: cat.level3_slug,
    category_specialty_label: cat.level3_label_de,
    category_focus: cat.level4_slug || null,
    category_focus_label: cat.level4_label_de || null,
    type_id: cat.level1_id,
    area_id: cat.level2_id,
    specialty_id: cat.level3_id,
    focus_id: cat.level4_id,
    is_primary: cat.is_primary
  }));
}

/**
 * Unified Provider API
 * Handles all provider-related endpoints via action parameter
 *
 * Actions:
 * - GET ?action=profile&slug=xxx  → Get provider profile
 * - GET ?action=directory         → Get provider directory listing
 * - POST action=validate-slug     → Validate a proposed slug
 * - POST action=course-assist     → KI-Vorschläge im Kursformular (Bearer-Token)
 */
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  // Initialize Supabase
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseKey) {
    return res.status(500).json({ error: 'Missing environment variables' });
  }

  const supabase = createClient(supabaseUrl, supabaseKey);
  const baseUrl = (process.env.VITE_SITE_URL || 'https://kursnavi.ch').replace(/\/$/, '');

  // Determine action
  const action = req.query.action || req.body?.action;

  try {
    // ============================================
    // ACTION: profile - Get provider by slug
    // ============================================
    if (action === 'profile') {
      if (req.method !== 'GET') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const { slug } = req.query;

      if (!slug) {
        return res.status(400).json({ error: 'Missing slug parameter' });
      }

      // Alias-Pruefung (alter Slug) und Profilabfrage sind voneinander
      // unabhaengig und laufen deshalb parallel statt nacheinander. Im
      // Normalfall — kein Alias — sparen wir damit einen ganzen Roundtrip.
      const [aliasResult, fullQuery] = await Promise.all([
        supabase
          .from('provider_slug_aliases')
          .select('new_slug, provider_id')
          .eq('old_slug', slug)
          .order('created_at', { ascending: false })
          .limit(1)
          .single(),
        // Try with show_email_publicly first, fallback without it if column doesn't exist yet
        supabase
          .from('profiles')
          .select(`
            id, full_name, slug, logo_url, cover_image_url,
            show_email_publicly, profile_published_at, website_url, street, city, canton,
            additional_locations, verification_status, package_tier, bio_text, certificates,
            phone, social_linkedin, social_instagram, social_facebook, social_youtube
          `)
          .eq('slug', slug)
          .single(),
      ]);

      const aliasData = aliasResult.data;

      if (aliasData) {
        return res.status(200).json({
          redirect: true,
          newSlug: aliasData.new_slug,
          canonicalUrl: `${baseUrl}/anbieter/${aliasData.new_slug}`
        });
      }

      // Fetch provider by slug
      let provider;
      let providerError;

      if (fullQuery.error) {
        // Fallback query without new columns (pre-migration)
        const fallbackQuery = await supabase
          .from('profiles')
          .select(`
            id, full_name, slug, logo_url, cover_image_url,
            show_email_publicly, profile_published_at, website_url, city, canton,
            additional_locations, verification_status, package_tier, bio_text, certificates
          `)
          .eq('slug', slug)
          .single();

        if (fallbackQuery.error) {
          // Last resort: without show_email_publicly
          const minimalQuery = await supabase
            .from('profiles')
            .select(`
              id, full_name, slug, logo_url, cover_image_url,
              profile_published_at, website_url, city, canton,
              additional_locations, verification_status, package_tier, bio_text, certificates
            `)
            .eq('slug', slug)
            .single();

          provider = minimalQuery.data ? { ...minimalQuery.data, show_email_publicly: false } : null;
          providerError = minimalQuery.error;
        } else {
          provider = fallbackQuery.data ? { ...fallbackQuery.data } : null;
          providerError = fallbackQuery.error;
        }
      } else {
        provider = fullQuery.data;
        providerError = null;
      }

      if (providerError || !provider) {
        return res.status(404).json({ error: 'Provider not found' });
      }

      // Sichtbarkeit: Bezahlte Anbieter mit veroeffentlichtem Profil erhalten
      // das volle Profil. Alle anderen (Basic, oder bezahlt ohne veroeffent-
      // lichtes Profil) erhalten ein schlankes Profil mit Name, Standort und
      // Kursen — aber OHNE externe Links. Ob es mindestens einen
      // veroeffentlichten Kurs gibt, wird weiter unten geprueft.
      const tier = (provider.package_tier || 'basic').toLowerCase();
      const isPaidProfile = isPaidPublishedProfile(provider);

      // Entitlements
      const entitlements = {
        tier,
        isPaidProfile,
        hasPublicProfile: true,
        isDirectoryListed: true,
        hasReviews: isPaidProfile && tier === 'enterprise',
        isFeatured: isPaidProfile && tier === 'enterprise',
        hasCoverImage: isPaidProfile && tier === 'enterprise',
        // null = keine klickbaren externen Links (Basic)
        homepageLinkRel: !isPaidProfile ? null : (tier === 'enterprise' ? 'sponsored noopener' : 'nofollow noopener')
      };

      // Kurse des Anbieters direkt ueber user_id laden. Frueher lief hier erst
      // eine reine ID-Abfrage und danach dieselbe Menge noch einmal ueber
      // .in('id', ...) — ein vollstaendig redundanter Roundtrip.
      const providerId = provider.id;

      const { data: fullCourses, error: fullError } = await supabase
        .from('courses')
        .select(`id, title, description, price, category_type, category_area,
          category_specialty, category_focus, canton, booking_type, image_url, created_at, status, is_prio, delivery_types, delivery_type`)
        .eq('user_id', providerId)
        .order('created_at', { ascending: false });

      if (fullError) {
        console.error('Error loading full courses:', fullError.message);
      }

      let courses = [];
      if (fullCourses && fullCourses.length > 0) {
        const courseIdList = fullCourses.map(c => c.id);
        const { data: categoriesData, error: categoriesError } = await supabase
          .from('v_course_full_categories')
          .select('*')
          .in('course_id', courseIdList);

        if (categoriesError) {
          console.error('Error loading provider course categories:', categoriesError.message);
        }

        const categoriesByCourseId = (categoriesData || []).reduce((acc, cat) => {
          if (!acc[cat.course_id]) acc[cat.course_id] = [];
          acc[cat.course_id].push(cat);
          return acc;
        }, {});

        courses = (fullCourses || []).map((course) => ({
          ...course,
          instructor_website_url: isPaidProfile ? (provider.website_url || null) : null,
          instructor_homepage_link_rel: entitlements.homepageLinkRel,
          category_type: normalizeCategoryType(course.category_type),
          all_categories: (categoriesByCourseId[course.id] || []).length > 0
            ? mapCourseCategories(categoriesByCourseId[course.id] || [])
            : buildSyntheticCategories({ ...course, category_type: normalizeCategoryType(course.category_type) })
        }));
      }

      // Filter for published courses (status = 'published' OR status is null/undefined for legacy)
      const publishedCourses = (courses || []).filter(c => {
        const isPublished = c.status === 'published' || c.status === null || c.status === undefined;
        return isPublished;
      });

      // Ohne bezahltes Profil nur sichtbar, wenn es mindestens einen
      // veroeffentlichten Kurs gibt (sonst gibt es nichts anzufragen).
      if (!isPaidProfile && publishedCourses.length === 0) {
        return res.status(404).json({ error: 'Provider not found' });
      }

      // Get user's account email for public display (if enabled, paid only)
      let contactEmail = null;
      if (isPaidProfile && provider.show_email_publicly) {
        // Fetch email from auth.users using service role
        const { data: userData, error: userError } = await supabase.auth.admin.getUserById(provider.id);
        if (!userError && userData?.user?.email) {
          contactEmail = userData.user.email;
        }
      }

      // Default cover image for non-Enterprise or if not set
      const defaultCoverImage = "https://nplxmpfasgpumpiddjfl.supabase.co/storage/v1/object/public/course-images/ca3c9cbb76c1d0b4b0bf300cdbd3bf39.jpg";

      // Parse additional_locations (stored as JSON string in DB)
      let additionalLocations = [];
      if (provider.additional_locations) {
        try {
          const parsed = JSON.parse(provider.additional_locations);
          if (Array.isArray(parsed)) {
            additionalLocations = parsed;
          }
        } catch {
          // If not valid JSON, try comma-separated format
          const items = provider.additional_locations.split(',').map(s => s.trim()).filter(Boolean);
          additionalLocations = items.map(city => ({ city, canton: '' }));
        }
      }

      // Build response
      const publicProfile = {
        id: provider.id,
        name: provider.full_name,
        slug: provider.slug,
        description: provider.bio_text,
        logoUrl: provider.logo_url,
        coverImageUrl: entitlements.hasCoverImage ? (provider.cover_image_url || defaultCoverImage) : defaultCoverImage,
        // Externe Kontaktwege nur fuer bezahlte Profile — bei Basic werden sie
        // gar nicht erst ausgeliefert (kein 1-Klick-Abfluss am Formular vorbei).
        websiteUrl: isPaidProfile ? (provider.website_url || null) : null,
        showEmailPublicly: isPaidProfile ? (provider.show_email_publicly || false) : false,
        contactEmail: contactEmail,
        phone: isPaidProfile ? (provider.phone || null) : null,
        location: { street: provider.street || null, city: provider.city, canton: provider.canton },
        additionalLocations: additionalLocations,
        isVerified: provider.verification_status === 'verified',
        certificates: provider.certificates || [],
        publishedAt: provider.profile_published_at,
        courseCount: publishedCourses?.length || 0,
        socialLinkedin: isPaidProfile ? (provider.social_linkedin || null) : null,
        socialInstagram: isPaidProfile ? (provider.social_instagram || null) : null,
        socialFacebook: isPaidProfile ? (provider.social_facebook || null) : null,
        socialYoutube: isPaidProfile ? (provider.social_youtube || null) : null
      };

      const seoMeta = {
        title: `${provider.full_name} - Kursanbieter | KursNavi`,
        description: (provider.bio_text || '').substring(0, 155) + '...',
        canonicalUrl: `${baseUrl}/anbieter/${provider.slug}`,
        ogImage: provider.logo_url || `${baseUrl}/og-default.jpg`
      };

      const schemaOrg = {
        '@context': 'https://schema.org',
        '@type': 'EducationalOrganization',
        name: provider.full_name,
        url: `${baseUrl}/anbieter/${provider.slug}`,
        logo: provider.logo_url,
        description: provider.bio_text,
        address: {
          '@type': 'PostalAddress',
          ...(provider.street ? { streetAddress: provider.street } : {}),
          addressLocality: provider.city,
          addressRegion: provider.canton,
          addressCountry: 'CH'
        },
        ...(() => {
          const links = isPaidProfile
            ? [provider.website_url, provider.social_linkedin, provider.social_instagram, provider.social_facebook, provider.social_youtube].filter(Boolean)
            : [];
          return links.length > 0 ? { sameAs: links } : {};
        })()
      };

      return res.status(200).json({
        provider: publicProfile,
        entitlements,
        courses: publishedCourses || [],
        seo: seoMeta,
        schema: schemaOrg,
        _debug: {
          totalCoursesFound: courses?.length || 0,
          publishedCoursesCount: publishedCourses?.length || 0,
          providerId: provider.id
        }
      });
    }

    // ============================================
    // ACTION: directory - List providers
    // ============================================
    if (action === 'directory') {
      if (req.method !== 'GET') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const {
        canton, city, verified,
        level1_id, level2_id, level3_id, level4_id,
        q: searchQuery,
        limit: limitParam, offset: offsetParam
      } = req.query;
      const limit = Math.min(parseInt(limitParam) || 50, 100);
      const offset = parseInt(offsetParam) || 0;

      // Step 1: If category or search filter is active, find matching provider IDs
      let filteredProviderIds = null;

      if (level1_id || level2_id || level3_id || level4_id || searchQuery) {
        let matchingCourseIds = null;

        // --- Category filtering via course_category_assignments (new taxonomy schema) ---
        // Resolves the taxonomy hierarchy (level1→level2→level3) and then filters
        // assignments by the resolved level3 IDs. Uses is_active filters and a
        // post-query verification step to prevent cross-type leakage.
        if (level1_id || level2_id || level3_id || level4_id) {
          let targetLevel3Ids = null;

          if (level3_id) {
            targetLevel3Ids = [level3_id];
          } else if (level2_id) {
            const { data: lvl3s } = await supabase
              .from('taxonomy_level3')
              .select('id')
              .eq('level2_id', level2_id)
              .eq('is_active', true);
            targetLevel3Ids = (lvl3s || []).map(s => s.id);
          } else if (level1_id) {
            const { data: lvl2s } = await supabase
              .from('taxonomy_level2')
              .select('id')
              .eq('level1_id', level1_id)
              .eq('is_active', true);
            const lvl2Ids = (lvl2s || []).map(a => a.id);
            if (lvl2Ids.length > 0) {
              const { data: lvl3s } = await supabase
                .from('taxonomy_level3')
                .select('id')
                .in('level2_id', lvl2Ids)
                .eq('is_active', true);
              targetLevel3Ids = (lvl3s || []).map(s => s.id);
            } else {
              targetLevel3Ids = [];
            }
          }

          if (targetLevel3Ids !== null && targetLevel3Ids.length === 0) {
            return res.status(200).json({
              providers: [],
              pagination: { total: 0, limit, offset, hasMore: false },
              filters: { canton: canton || null, verified: verified === 'true', q: searchQuery || null }
            });
          }

          let assignmentQuery = supabase
            .from('course_category_assignments')
            .select('course_id');
          if (targetLevel3Ids !== null) {
            assignmentQuery = assignmentQuery.in('level3_id', targetLevel3Ids);
          }
          if (level4_id) {
            assignmentQuery = assignmentQuery.eq('level4_id', level4_id);
          }

          const { data: assignments, error: assignErr } = await assignmentQuery;
          if (assignErr) throw assignErr;

          matchingCourseIds = [...new Set((assignments || []).map(a => a.course_id))];

          if (matchingCourseIds.length === 0) {
            return res.status(200).json({
              providers: [],
              pagination: { total: 0, limit, offset, hasMore: false },
              filters: { canton: canton || null, verified: verified === 'true', q: searchQuery || null }
            });
          }
        }

        // Build course query (optionally restricted to matched course IDs)
        const buildMatchingCourseQuery = () => {
          let courseQuery = supabase
            .from('courses')
            .select('id, user_id')
            .or('status.eq.published,status.is.null');

          if (matchingCourseIds !== null) {
            courseQuery = courseQuery.in('id', matchingCourseIds);
          }

          if (searchQuery) {
            const searchTerm = `%${searchQuery}%`;
            courseQuery = courseQuery.or(`title.ilike.${searchTerm},description.ilike.${searchTerm}`);
          }

          return courseQuery.order('id', { ascending: true });
        };

        const matchingCourses = await fetchAllRows(buildMatchingCourseQuery);

        filteredProviderIds = [...new Set((matchingCourses || []).map(c => c.user_id))];

        if (filteredProviderIds.length === 0) {
          return res.status(200).json({
            providers: [],
            pagination: { total: 0, limit, offset, hasMore: false },
            filters: { canton: canton || null, verified: verified === 'true', q: searchQuery || null }
          });
        }
      }

      // Step 2: Alle veroeffentlichten Kurse laden (seitenweise). Daraus
      // ergeben sich die sichtbaren Anbieter (mind. 1 veroeffentlichter Kurs),
      // die Kursanzahl, die Kategorien und ob etwas online buchbar ist.
      const publishedCourseRows = await fetchAllRows(() => supabase
        .from('courses')
        .select('id, user_id, category_type, category_area, booking_type')
        .or('status.eq.published,status.is.null')
        .order('id', { ascending: true }));

      const courseCounts = {};
      const providerCategories = {};
      const hasBookable = {};

      publishedCourseRows.forEach(c => {
        if (!c.user_id) return;
        courseCounts[c.user_id] = (courseCounts[c.user_id] || 0) + 1;

        // Collect unique categories per provider
        if (!providerCategories[c.user_id]) {
          providerCategories[c.user_id] = { types: new Set(), areas: new Set() };
        }
        if (c.category_type) providerCategories[c.user_id].types.add(c.category_type);
        if (c.category_area) providerCategories[c.user_id].areas.add(c.category_area);

        // Track if provider has at least one course bookable through the platform
        if (c.booking_type === 'platform' || c.booking_type === 'platform_flex') {
          hasBookable[c.user_id] = true;
        }
      });

      let candidateIds = Object.keys(courseCounts);
      if (filteredProviderIds !== null) {
        const filteredSet = new Set(filteredProviderIds);
        candidateIds = candidateIds.filter(id => filteredSet.has(id));
      }

      // Step 3: Profile der Kandidaten laden (in Bloecken, damit die URL der
      // Abfrage nicht zu lang wird). Ein Slug ist Pflicht, sonst gibt es keine
      // Profilseite, auf die die Karte verlinken koennte.
      const PROFILE_CHUNK_SIZE = 150;
      const providers = [];
      for (let i = 0; i < candidateIds.length; i += PROFILE_CHUNK_SIZE) {
        const chunk = candidateIds.slice(i, i + PROFILE_CHUNK_SIZE);
        let profileQuery = supabase
          .from('profiles')
          .select(`id, full_name, slug, provider_description, logo_url, city, canton,
            verification_status, package_tier, profile_published_at, bio_text`)
          .in('id', chunk)
          .not('slug', 'is', null);

        // Location filters
        if (canton) profileQuery = profileQuery.eq('canton', canton);
        if (city) profileQuery = profileQuery.ilike('city', `%${city}%`);
        if (verified === 'true') profileQuery = profileQuery.eq('verification_status', 'verified');

        const { data: profileRows, error: profileError } = await profileQuery;
        if (profileError) throw profileError;
        providers.push(...(profileRows || []));
      }

      const sortedResults = providers
        .map(p => {
          const isPaid = isPaidPublishedProfile(p);
          return {
            id: p.id,
            name: p.full_name,
            slug: p.slug,
            description: (p.provider_description || p.bio_text || '').substring(0, 150),
            logoUrl: p.logo_url,
            location: { city: p.city, canton: p.canton },
            // Badges (Verifiziert, Partner) nur fuer bezahlte Profile
            isVerified: isPaid && p.verification_status === 'verified',
            isPaid,
            tier: isPaid ? p.package_tier : 'basic',
            isFeatured: isPaid && p.package_tier === 'enterprise',
            hasBookableCourse: !!hasBookable[p.id],
            courseCount: courseCounts[p.id] || 0,
            categories: {
              types: providerCategories[p.id] ? Array.from(providerCategories[p.id].types) : [],
              areas: providerCategories[p.id] ? Array.from(providerCategories[p.id].areas) : []
            },
            publishedAt: isPaid ? p.profile_published_at : null
          };
        })
        .filter(p => p.courseCount > 0)
        .sort((a, b) => {
          // Anbieter-Ranking (v3.0):
          // 1) Bezahlte Anbieter (pro/premium/enterprise, Profil veroeffentlicht)
          //    immer zuerst — untereinander gleich behandelt:
          //    verifiziert → buchbar → mehr aktive Kurse → Datum → ID
          // 2) Danach alle uebrigen Anbieter nach Anzahl veroeffentlichter Kurse.
          const paidDiff = (b.isPaid ? 1 : 0) - (a.isPaid ? 1 : 0);
          if (paidDiff !== 0) return paidDiff;

          if (a.isPaid) {
            const verifiedDiff = (b.isVerified ? 1 : 0) - (a.isVerified ? 1 : 0);
            if (verifiedDiff !== 0) return verifiedDiff;
            const bookableDiff = (b.hasBookableCourse ? 1 : 0) - (a.hasBookableCourse ? 1 : 0);
            if (bookableDiff !== 0) return bookableDiff;
          }
          if (b.courseCount !== a.courseCount) return b.courseCount - a.courseCount;
          // Deterministic tiebreaker for stable SEO/indexing
          const dateA = a.publishedAt ? new Date(a.publishedAt).getTime() : 0;
          const dateB = b.publishedAt ? new Date(b.publishedAt).getTime() : 0;
          if (dateB !== dateA) return dateB - dateA;
          const nameDiff = String(a.name || '').localeCompare(String(b.name || ''), 'de');
          if (nameDiff !== 0) return nameDiff;
          return String(a.id).localeCompare(String(b.id));
        });

      // Sortierung ueber ALLE Treffer, danach erst die Seite ausschneiden —
      // so stimmt die Reihenfolge auch beim Nachladen ("Mehr Anbieter laden").
      const total = sortedResults.length;
      const results = sortedResults.slice(offset, offset + limit);

      return res.status(200).json({
        providers: results,
        pagination: { total, limit, offset, hasMore: offset + limit < total },
        filters: {
          canton: canton || null,
          city: city || null,
          verified: verified === 'true',
          level1_id: level1_id || null,
          level2_id: level2_id || null,
          level3_id: level3_id || null,
          level4_id: level4_id || null,
          q: searchQuery || null
        }
      });
    }

    // ============================================
    // ACTION: debug-provider - Show a provider's course assignments & taxonomy mapping
    // Usage: GET ?action=debug-provider&slug=xxx
    // ============================================
    if (action === 'debug-provider') {
      if (req.method !== 'GET') {
        return res.status(405).json({ error: 'Method not allowed' });
      }
      const adminSecret = process.env.ADMIN_CONSOLE_SECRET;
      if (!adminSecret) {
        return res.status(500).json({ error: 'Debug endpoint not configured' });
      }
      const incoming = req.headers['x-admin-secret'];
      if (!safeCompareSecret(incoming, adminSecret)) {
        return res.status(401).json({ error: 'Unauthorized - admin access required' });
      }
      const { slug } = req.query;
      if (!slug) return res.status(400).json({ error: 'slug required' });

      // Find provider
      const { data: profile } = await supabase
        .from('profiles')
        .select('id, full_name, slug')
        .eq('slug', slug)
        .single();
      if (!profile) return res.status(404).json({ error: 'Provider not found' });

      // Get all courses
      const { data: courses } = await supabase
        .from('courses')
        .select('id, title, status, category_type, category_area, category_level3_id, category_level4_id')
        .eq('user_id', profile.id)
        .or('status.eq.published,status.is.null');

      // Get all assignments for those courses
      const courseIds = (courses || []).map(c => c.id);
      let assignments = [];
      if (courseIds.length > 0) {
        const { data: a } = await supabase
          .from('course_category_assignments')
          .select('course_id, level3_id, level4_id, is_primary')
          .in('course_id', courseIds);
        assignments = a || [];
      }

      // Resolve each level3_id → level2 → level1 path
      const level3Ids = [...new Set(assignments.map(a => a.level3_id).filter(Boolean))];
      let pathMap = {};
      if (level3Ids.length > 0) {
        const { data: l3data } = await supabase
          .from('taxonomy_level3')
          .select('id, slug, label_de, level2_id, is_active')
          .in('id', level3Ids);

        const l2ids = [...new Set((l3data || []).map(l => l.level2_id))];
        const { data: l2data } = await supabase
          .from('taxonomy_level2')
          .select('id, slug, label_de, level1_id, is_active')
          .in('id', l2ids);

        const l1ids = [...new Set((l2data || []).map(l => l.level1_id))];
        const { data: l1data } = await supabase
          .from('taxonomy_level1')
          .select('id, slug, label_de')
          .in('id', l1ids);

        const l2map = Object.fromEntries((l2data || []).map(l => [l.id, l]));
        const l1map = Object.fromEntries((l1data || []).map(l => [l.id, l]));

        (l3data || []).forEach(l3 => {
          const l2 = l2map[l3.level2_id];
          const l1 = l2 ? l1map[l2.level1_id] : null;
          pathMap[l3.id] = {
            level3: { id: l3.id, slug: l3.slug, label: l3.label_de, is_active: l3.is_active },
            level2: l2 ? { id: l2.id, slug: l2.slug, label: l2.label_de, is_active: l2.is_active } : null,
            level1: l1 ? { id: l1.id, slug: l1.slug, label: l1.label_de } : null
          };
        });
      }

      // Enrich assignments with resolved paths
      const enrichedAssignments = assignments.map(a => ({
        ...a,
        path: pathMap[a.level3_id] || null
      }));

      return res.status(200).json({
        provider: { id: profile.id, name: profile.full_name, slug: profile.slug },
        courses: courses || [],
        assignments: enrichedAssignments,
        summary: {
          totalCourses: (courses || []).length,
          totalAssignments: assignments.length,
          primaryAssignments: assignments.filter(a => a.is_primary).length,
          typesViaAssignments: [...new Set(enrichedAssignments
            .filter(a => a.is_primary && a.path?.level1)
            .map(a => a.path.level1.slug))]
        }
      });
    }

    // ============================================
    // ACTION: validate-slug - Validate proposed slug
    // ============================================
    if (action === 'validate-slug') {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const { slug, providerId, authToken } = req.body;

      // Verify user is authenticated and owns this provider ID
      if (!providerId || !authToken) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Verify the auth token matches the provider
      const { data: authUser, error: authError } = await supabase.auth.getUser(authToken);
      if (authError || !authUser?.user || authUser.user.id !== providerId) {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      if (!slug) {
        return res.status(400).json({ valid: false, error: 'Slug is required' });
      }

      // Validate format
      const formatRegex = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
      if (!formatRegex.test(slug)) {
        return res.status(200).json({
          valid: false, available: false, canChange: true,
          error: 'Slug muss Kleinbuchstaben, Zahlen und Bindestriche enthalten'
        });
      }

      if (slug.length < 3) {
        return res.status(200).json({
          valid: false, available: false, canChange: true,
          error: 'Slug muss mindestens 3 Zeichen lang sein'
        });
      }

      if (slug.length > 50) {
        return res.status(200).json({
          valid: false, available: false, canChange: true,
          error: 'Slug darf maximal 50 Zeichen lang sein'
        });
      }

      const reservedSlugs = ['admin', 'api', 'login', 'dashboard', 'search', 'new', 'edit', 'delete', 'kursnavi', 'support', 'help'];
      if (reservedSlugs.includes(slug)) {
        return res.status(200).json({
          valid: false, available: false, canChange: true,
          error: 'Dieser Slug ist reserviert'
        });
      }

      // Check availability
      const { data: existingProvider } = await supabase
        .from('profiles')
        .select('id, slug')
        .eq('slug', slug)
        .single();

      const isTakenByOther = existingProvider && existingProvider.id !== providerId;

      // Generate suggestions
      let suggestions = [];
      if (isTakenByOther) {
        for (let i = 2; i <= 5; i++) {
          const suggestion = `${slug}-${i}`;
          const { data: check } = await supabase.from('profiles').select('id').eq('slug', suggestion).single();
          if (!check) {
            suggestions.push(suggestion);
            if (suggestions.length >= 3) break;
          }
        }
      }

      // Check cooldown
      let canChange = true;
      let cooldownEnds = null;

      if (providerId && existingProvider?.id !== providerId) {
        const { data: provider } = await supabase
          .from('profiles')
          .select('last_slug_change_at')
          .eq('id', providerId)
          .single();

        if (provider?.last_slug_change_at) {
          const lastChange = new Date(provider.last_slug_change_at);
          const daysSinceChange = (new Date() - lastChange) / (1000 * 60 * 60 * 24);
          if (daysSinceChange < 30) {
            canChange = false;
            cooldownEnds = new Date(lastChange.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
          }
        }
      }

      return res.status(200).json({
        valid: formatRegex.test(slug) && slug.length >= 3 && !reservedSlugs.includes(slug),
        available: !isTakenByOther,
        canChange,
        cooldownEnds,
        suggestions: isTakenByOther ? suggestions : []
      });
    }

    // ============================================
    // ACTION: toggle-publish - Publish or unpublish provider profile
    // ============================================
    if (action === 'toggle-publish') {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const { providerId, authToken, publish } = req.body;

      if (!providerId || !authToken) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Verify auth: must be the provider themselves OR an admin
      const { data: authUser, error: authError } = await supabase.auth.getUser(authToken);
      if (authError || !authUser?.user) {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      if (authUser.user.id !== providerId) {
        const { data: callerProfile } = await supabase
          .from('profiles')
          .select('role')
          .eq('id', authUser.user.id)
          .single();

        if (callerProfile?.role !== 'admin') {
          return res.status(403).json({ error: 'Forbidden' });
        }
      }

      // Check tier eligibility
      const { data: profile } = await supabase
        .from('profiles')
        .select('package_tier, slug, full_name')
        .eq('id', providerId)
        .single();

      if (!profile) {
        return res.status(404).json({ error: 'Profile not found' });
      }

      const tier = (profile.package_tier || 'basic').toLowerCase();
      if (!['pro', 'premium', 'enterprise'].includes(tier)) {
        return res.status(403).json({ error: 'Pro-Paket oder höher erforderlich' });
      }

      const updateData = {
        profile_published_at: publish ? new Date().toISOString() : null
      };

      // Auto-generate slug on first publish if not set
      if (publish && !profile.slug && profile.full_name) {
        const slugBase = profile.full_name.toLowerCase()
          .replace(/[äÄ]/g, 'ae').replace(/[öÖ]/g, 'oe').replace(/[üÜ]/g, 'ue')
          .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        updateData.slug = slugBase || `anbieter-${providerId.slice(0, 8)}`;
      }

      const { data: updated, error: updateError } = await supabase
        .from('profiles')
        .update(updateData)
        .eq('id', providerId)
        .select('profile_published_at, slug')
        .single();

      if (updateError) {
        console.error('toggle-publish update error:', updateError);
        return res.status(500).json({ error: 'Update fehlgeschlagen' });
      }

      return res.status(200).json({
        profile_published_at: updated.profile_published_at,
        slug: updated.slug
      });
    }

    // ============================================
    // ACTION: debug - Debug course matching (admin only)
    // ============================================
    if (action === 'debug') {
      // Require admin secret for debug endpoint
      const adminSecret = process.env.ADMIN_CONSOLE_SECRET;
      if (!adminSecret) {
        return res.status(500).json({ error: 'Debug endpoint not configured' });
      }
      const incoming = req.headers['x-admin-secret'];
      if (!safeCompareSecret(incoming, adminSecret)) {
        return res.status(401).json({ error: 'Unauthorized - admin access required' });
      }

      const { slug: debugSlug } = req.query;

      if (!debugSlug) {
        return res.status(400).json({ error: 'Missing slug parameter' });
      }

      // Get provider
      const { data: debugProvider } = await supabase
        .from('profiles')
        .select('id, full_name, slug, package_tier')
        .eq('slug', debugSlug)
        .single();

      if (!debugProvider) {
        return res.status(404).json({ error: 'Provider not found' });
      }

      // Get ALL courses with user_id match (no limit)
      const { data: allCourses, error: courseError } = await supabase
        .from('courses')
        .select('id, title, status, user_id')
        .eq('user_id', debugProvider.id);

      // Filter published courses
      const publishedCourses = (allCourses || []).filter(c =>
        c.status === 'published' || c.status === null || c.status === undefined
      );

      // Status distribution
      const statusDist = (allCourses || []).reduce((acc, c) => {
        const key = c.status || 'null';
        acc[key] = (acc[key] || 0) + 1;
        return acc;
      }, {});

      return res.status(200).json({
        provider: {
          id: debugProvider.id,
          full_name: debugProvider.full_name,
          slug: debugProvider.slug,
          package_tier: debugProvider.package_tier
        },
        courseError: courseError?.message || null,
        totalCourses: allCourses?.length || 0,
        publishedCourses: publishedCourses.length,
        statusDistribution: statusDist,
        allCourses: (allCourses || []).map(c => ({
          id: c.id,
          title: c.title.substring(0, 50),
          status: c.status,
          isPublished: c.status === 'published' || c.status === null || c.status === undefined
        }))
      });
    }

    // ============================================
    // ACTION: course-assist - KI-Vorschläge im Kursformular
    // ============================================
    if (action === 'course-assist') {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const authHeader = String(req.headers?.authorization || '');
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (!token) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const { data: authUser, error: authError } = await supabase.auth.getUser(token);
      if (authError || !authUser?.user?.id) {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      const validation = validateCourseAssistInput(req.body || {});
      if (!validation.ok) {
        return res.status(400).json({ error: validation.error });
      }
      if (isCourseAssistRateLimited(authUser.user.id)) {
        return res.status(429).json({ error: 'Zu viele KI-Anfragen in kurzer Zeit. Bitte versuche es in ein paar Minuten erneut.' });
      }

      const result = await runCourseAssist(validation.input);
      if (result.status === 'not_configured') {
        return res.status(503).json({ error: 'Der KI-Assistent ist noch nicht eingerichtet.', code: 'not_configured' });
      }
      if (result.status !== 'ok') {
        // Diagnose ohne API-Key und ohne Text des Anbieters.
        console.warn('course-assist failed:', JSON.stringify({ code: result.code, ...(result.detail || {}) }));
        return res.status(502).json({ error: 'Die KI hat gerade nicht geantwortet. Bitte versuche es erneut oder fülle die Felder selbst aus.', code: result.code });
      }
      return res.status(200).json({ suggestion: result.suggestion });
    }

    // ============================================
    // ACTION: box-course-assist - Kurs-in-a-Box: KI-Vorschlag im 5-Minuten-Wizard
    // (nur bei ENABLE_KURS_IN_A_BOX=true; sonst wie eine unbekannte Aktion)
    // ============================================
    if (action === 'box-course-assist' && isKursInABoxServerEnabled()) {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const authHeader = String(req.headers?.authorization || '');
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (!token) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const { data: authUser, error: authError } = await supabase.auth.getUser(token);
      if (authError || !authUser?.user?.id) {
        return res.status(401).json({ error: 'Unauthorized' });
      }

      const validation = validateBoxAssistInput(req.body || {});
      if (!validation.ok) {
        return res.status(400).json({ error: validation.error });
      }
      if (isCourseAssistRateLimited(authUser.user.id)) {
        return res.status(429).json({ error: 'Zu viele KI-Anfragen in kurzer Zeit. Bitte versuche es in ein paar Minuten erneut.' });
      }

      const result = await runBoxCourseAssist(validation.input, {
        // Diagnose ohne API-Key und ohne Text: vorübergehender Fehler, 2. Versuch folgt.
        onRetry: (failed) => console.warn('box-course-assist retry:', JSON.stringify({ code: failed.code, ...(failed.detail || {}) })),
      });
      if (result.status === 'not_configured') {
        return res.status(503).json({ error: 'Der KI-Assistent ist noch nicht eingerichtet. Du kannst die Felder selbst ausfüllen.', code: 'not_configured' });
      }
      if (result.status !== 'ok') {
        console.warn('box-course-assist failed:', JSON.stringify({ code: result.code, attempts: result.attempts, ...(result.detail || {}) }));
        return res.status(502).json({ error: 'Die KI hat gerade nicht geantwortet. Bitte versuche es erneut oder fülle die Felder selbst aus.', code: result.code });
      }
      return res.status(200).json({ suggestion: result.suggestion });
    }

    // Unknown action
    return res.status(400).json({ error: 'Unknown action. Use: profile, directory, validate-slug, course-assist, or debug' });

  } catch (error) {
    console.error('Provider API error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
