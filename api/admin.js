import { createClient } from '@supabase/supabase-js';

/**
 * Unified Admin API
 * Handles admin profile operations via action parameter
 *
 * Actions:
 * - GET ?action=profiles           → Get all profiles
 * - GET ?action=courses            → Get all courses, including drafts
 * - GET ?action=user-data          → Get dashboard data for a user (impersonation)
 * - POST action=set-tier           → Set user package tier
 * - POST action=set-verify         → Set user verification status
 * - POST action=save-course        → Create/update a course (impersonation)
 * - POST action=delete-course      → Delete a course (impersonation)
 * - POST action=set-course-status  → Update course status (impersonation)
 * - POST action=save-profile       → Save provider profile (impersonation)
 * - POST action=upload-profile-image → Upload provider logo/cover (impersonation)
 * - POST action=set-course-prio    → Toggle course prio flag (impersonation)
 * - GET ?action=box-data           → Kurs-in-a-Box data of a user (impersonation)
 */

// Kurs-in-a-Box (action=box-data): dieselben Spalten, die das Dashboard sonst
// selbst lädt (BOX_COURSE_PUBLIC_COLUMNS / BOX_BOOKING_TUTOR_COLUMNS in
// src/lib/kursInABox.js; ein Test hält beide Listen gleich).
export const ADMIN_BOX_TUTOR_COLUMNS = 'id, display_name, headline, bio, photo_url, stripe_connect_account_id, stripe_onboarding_complete';
export const ADMIN_BOX_COURSE_COLUMNS = 'id, slug, title, status, start_at, display_price_chf, tutor_price_chf, min_participants, max_participants, description, learning_outcomes, duration_minutes, session_count, schedule_note, location_mode, location_text, image_url';
export const ADMIN_BOX_BOOKING_COLUMNS = 'id, course_id, buyer_name, buyer_email, buyer_phone, company_name, status, source_ref, applied_total_chf, tutor_payout_chf, payment_link_expires_at, paid_at, refunded_at, created_at';

const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

function parseBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  try {
    return JSON.parse(req.body || '{}');
  } catch {
    return {};
  }
}

// UUID v4 validation helper
function isValidUUID(str) {
  if (!str || typeof str !== 'string') return false;
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return uuidRegex.test(str);
}

async function getOwnedCourse(supabaseAdmin, courseId) {
  const { data, error } = await supabaseAdmin
    .from('courses')
    .select('id, user_id, image_url, category_level3_id, category_specialty_id, category_area, category_specialty')
    .eq('id', courseId)
    .single();

  if (error || !data) {
    return { course: null, error: error || new Error('Kurs nicht gefunden') };
  }

  return { course: data, error: null };
}

async function hasCompleteStoredCategory(supabaseAdmin, course) {
  if (course?.category_level3_id != null || course?.category_specialty_id != null) {
    return true;
  }

  const { data, error } = await supabaseAdmin
    .from('course_category_assignments')
    .select('level3_id')
    .eq('course_id', course.id)
    .eq('is_primary', true);

  if (error) throw error;
  return (data || []).some((assignment) => assignment.level3_id != null);
}

export default async function handler(req, res) {
  // Check environment
  if (!supabaseUrl || !serviceKey) {
    return res.status(500).json({ error: 'Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY' });
  }

  const supabaseAdmin = createClient(supabaseUrl, serviceKey);
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid authorization header' });
  }

  const token = authHeader.replace('Bearer ', '');
  const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(token);
  if (authError || !authData?.user) {
    // Keep diagnostics useful for Preview environment mismatches without
    // logging bearer tokens or service-role credentials.
    console.error('[admin] token verification failed', {
      supabaseHost: (() => {
        try { return new URL(supabaseUrl).host; } catch { return 'invalid-url'; }
      })(),
      vercelEnv: process.env.VERCEL_ENV || 'unknown',
      code: authError?.code || null,
      name: authError?.name || null,
      message: authError?.message || null,
    });
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const { data: profile, error: profileError } = await supabaseAdmin
    .from('profiles')
    .select('role')
    .eq('id', authData.user.id)
    .single();

  if (profileError || profile?.role !== 'admin') {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const action = req.query.action || parseBody(req).action;

  try {
    // ============================================
    // ACTION: profiles - Get all profiles
    // ============================================
    if (action === 'profiles') {
      if (req.method !== 'GET') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const limit = Math.min(Math.max(parseInt(req.query.limit) || 25, 1), 500);
      const offset = Math.max(parseInt(req.query.offset) || 0, 0);
      const search = (req.query.q || '').trim();
      const role = (req.query.role || '').trim().toLowerCase();
      const sortBy = (req.query.sortBy || 'created_at').trim();
      const sortAsc = req.query.sortDir === 'asc';

      // Helper: fetch auth users and return a map { userId -> last_sign_in_at }
      const getAuthMap = async () => {
        const { data: authData } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
        const map = {};
        for (const u of (authData?.users || [])) {
          map[u.id] = u.last_sign_in_at || null;
        }
        return map;
      };

      let baseQuery = supabaseAdmin
        .from('profiles')
        .select('*', { count: 'exact' });

      if (role === 'teacher') {
        baseQuery = baseQuery.eq('role', 'teacher');
      } else if (role === 'student') {
        baseQuery = baseQuery.eq('role', 'student');
      }

      if (search) {
        baseQuery = baseQuery.or(
          `full_name.ilike.%${search}%,email.ilike.%${search}%`
        );
      }

      // Sort by last_sign_in_at: fetch all matching rows, merge auth data, sort in memory
      if (sortBy === 'last_sign_in_at') {
        const { data: allData, error: allError, count } = await baseQuery;
        if (allError) return res.status(500).json({ error: allError.message });

        const authMap = await getAuthMap();
        const merged = (allData || []).map(p => ({ ...p, last_sign_in_at: authMap[p.id] || null }));

        merged.sort((a, b) => {
          const aT = a.last_sign_in_at ? new Date(a.last_sign_in_at).getTime() : 0;
          const bT = b.last_sign_in_at ? new Date(b.last_sign_in_at).getTime() : 0;
          return sortAsc ? aT - bT : bT - aT;
        });

        return res.status(200).json({
          data: merged.slice(offset, offset + limit),
          pagination: {
            total: count || 0,
            limit,
            offset,
            hasMore: (offset + limit) < (count || 0)
          }
        });
      }

      // Sort by profile column (created_at, full_name, email)
      const validSortFields = ['created_at', 'full_name', 'email'];
      const dbSortField = validSortFields.includes(sortBy) ? sortBy : 'created_at';
      baseQuery = baseQuery.order(dbSortField, { ascending: sortAsc });
      baseQuery = baseQuery.range(offset, offset + limit - 1);

      const { data, error, count } = await baseQuery;
      if (error) { console.error('admin: Datenbankfehler', error); return res.status(500).json({ error: 'Datenbankfehler' }); }

      // Enrich page with last_sign_in_at from auth
      const authMap = await getAuthMap();
      const enriched = (data || []).map(p => ({ ...p, last_sign_in_at: authMap[p.id] || null }));

      return res.status(200).json({
        data: enriched,
        pagination: {
          total: count || 0,
          limit,
          offset,
          hasMore: (offset + limit) < (count || 0)
        }
      });
    }

    // ============================================
    // ACTION: courses - Get all courses, including drafts
    // ============================================
    if (action === 'courses') {
      if (req.method !== 'GET') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const { data, error } = await supabaseAdmin
        .from('courses')
        .select('*, course_events(*, bookings(count)), course_locations(*)')
        .order('created_at', { ascending: false })
        .limit(2000);

      if (error) { console.error('admin: Datenbankfehler', error); return res.status(500).json({ error: 'Datenbankfehler' }); }

      return res.status(200).json({ data: data || [] });
    }

    // ============================================
    // ACTION: set-tier - Set user package tier
    // ============================================
    if (action === 'set-tier') {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const { userId, package_tier } = parseBody(req);

      if (!userId || !package_tier) {
        return res.status(400).json({ error: 'Missing userId or package_tier' });
      }

      if (!isValidUUID(userId)) {
        return res.status(400).json({ error: 'Invalid userId format' });
      }

      const validTiers = ['basic', 'pro', 'premium', 'enterprise'];
      if (!validTiers.includes(package_tier.toLowerCase())) {
        return res.status(400).json({ error: 'Invalid package_tier' });
      }

      // Build update data with expiry logic
      const updateData = { package_tier, courses_allowed: null };

      const tierLower = package_tier.toLowerCase();
      if (['pro', 'premium', 'enterprise'].includes(tierLower)) {
        // Paid tier: set expiry to 1 year from now
        const expiresAt = new Date();
        expiresAt.setFullYear(expiresAt.getFullYear() + 1);
        updateData.package_expires_at = expiresAt.toISOString();
      } else if (tierLower === 'basic') {
        // Basic: clear expiry
        updateData.package_expires_at = null;
        updateData.package_stripe_session_id = null;
      }

      const { data, error } = await supabaseAdmin
        .from('profiles')
        .update(updateData)
        .eq('id', userId)
        .select('*')
        .single();

      if (error) { console.error('admin: Datenbankfehler', error); return res.status(500).json({ error: 'Datenbankfehler' }); }

      return res.status(200).json({ data });
    }

    // ============================================
    // ACTION: set-verify - Set verification status
    // ============================================
    if (action === 'set-verify') {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const { userId, newStatus } = parseBody(req);

      if (!userId || typeof newStatus !== 'boolean') {
        return res.status(400).json({ error: 'Missing userId or newStatus(boolean)' });
      }

      if (!isValidUUID(userId)) {
        return res.status(400).json({ error: 'Invalid userId format' });
      }

      // 1) Update profile
      const { error: profileError } = await supabaseAdmin
        .from('profiles')
        .update({
          is_professional: newStatus,
          verification_status: newStatus ? 'verified' : 'pending'
        })
        .eq('id', userId);

      if (profileError) return res.status(500).json({ error: profileError.message });

      // 2) Update all courses for this user
      const { error: coursesError } = await supabaseAdmin
        .from('courses')
        .update({ is_pro: newStatus })
        .eq('user_id', userId);

      if (coursesError) return res.status(500).json({ error: coursesError.message });

      return res.status(200).json({ ok: true });
    }

    // ============================================
    // ACTION: save-course - Create/update a course incl. events/categories
    // ============================================
    if (action === 'save-course') {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const {
        userId,
        courseId = null,
        course,
        validEvents = [],
        categories = [],
        locations = [],
        bookingType = '',
        locationMode = ''
      } = parseBody(req);

      if (!userId || !isValidUUID(userId)) {
        return res.status(400).json({ error: 'Missing or invalid userId' });
      }

      if (!course || typeof course !== 'object' || Array.isArray(course)) {
        return res.status(400).json({ error: 'Missing or invalid course payload' });
      }

      let activeCourseId = courseId;

      if (activeCourseId) {
        const { course: existingCourse, error: existingCourseError } = await getOwnedCourse(supabaseAdmin, activeCourseId);
        if (existingCourseError || !existingCourse) {
          return res.status(404).json({ error: 'Kurs nicht gefunden' });
        }
        if (existingCourse.user_id !== userId) {
          return res.status(403).json({ error: 'Kurs gehört nicht zum impersonierten Anbieter' });
        }
      }

      const coursePayload = {
        ...course,
        user_id: userId
      };

      if (activeCourseId) {
        const { error } = await supabaseAdmin
          .from('courses')
          .update(coursePayload)
          .eq('id', activeCourseId);

        if (error) { console.error('admin: Datenbankfehler', error); return res.status(500).json({ error: 'Datenbankfehler' }); }
      } else {
        const { data, error } = await supabaseAdmin
          .from('courses')
          .insert([coursePayload])
          .select('id')
          .single();

        if (error) { console.error('admin: Datenbankfehler', error); return res.status(500).json({ error: 'Datenbankfehler' }); }
        activeCourseId = data?.id;
      }

      if (!activeCourseId) {
        return res.status(500).json({ error: 'Kurs konnte nicht gespeichert werden' });
      }

      const sanitizedEvents = (Array.isArray(validEvents) ? validEvents : [])
        .filter(ev => ev && typeof ev === 'object' && ev.start_date);

      // A course that is explicitly in "Feste Standorte" mode has no events by
      // design — that is the only case in which clearing the table is intended.
      const clearsEventsOnPurpose = bookingType !== '' && bookingType !== 'platform' && locationMode === 'locations';

      // Guard against data loss: an empty (or fully invalid) event list from a
      // client that is *not* in locations mode must never replace saved Termine.
      // Previously any such payload deleted every row in course_events.
      if (sanitizedEvents.length === 0 && !clearsEventsOnPurpose) {
        const { count: savedEventCount, error: savedEventCountError } = await supabaseAdmin
          .from('course_events')
          .select('id', { count: 'exact', head: true })
          .eq('course_id', activeCourseId);

        if (savedEventCountError) {
          return res.status(500).json({ error: savedEventCountError.message });
        }

        if ((savedEventCount || 0) > 0) {
          return res.status(400).json({
            error: 'Der Kurs hat gespeicherte Termine, es wurde aber kein gültiger Termin übermittelt. Es wurde nichts gelöscht — bitte lade den Kurseditor neu und speichere erneut.'
          });
        }
      }

      const eventKeys = sanitizedEvents.map((ev) => (
        `${ev?.start_date || ''}|${ev?.location || ''}|${ev?.canton || ''}`
      ));
      const duplicateEventIndex = eventKeys.findIndex((key, index) => eventKeys.indexOf(key) !== index);
      if (duplicateEventIndex !== -1) {
        return res.status(400).json({
          error: 'Zwei Termine dürfen nicht dasselbe Startdatum, denselben Ort und Kanton haben'
        });
      }

      const existingEventIds = sanitizedEvents.map(ev => ev?.id).filter(Boolean);

      const { data: existingEvents, error: existingEventsError } = await supabaseAdmin
        .from('course_events')
        .select('id')
        .eq('course_id', activeCourseId);

      if (existingEventsError) {
        return res.status(500).json({ error: existingEventsError.message });
      }

      const eventIdsToDelete = (existingEvents || [])
        .map(ev => ev.id)
        .filter(id => !existingEventIds.includes(id));

      if (eventIdsToDelete.length > 0) {
        const { error: deleteError } = await supabaseAdmin
          .from('course_events')
          .delete()
          .in('id', eventIdsToDelete);

        if (deleteError) return res.status(500).json({ error: deleteError.message });
      }

      for (const ev of sanitizedEvents) {
        const eventPayload = {
          course_id: activeCourseId,
          start_date: ev.start_date,
          end_date: ev.end_date || null,
          location: ev.location,
          // Mirror the direct-save path in TeacherForm so an impersonated save
          // does not leave a stale canton on online/ausland events.
          canton: ev.type === 'online' ? null : ev.type === 'ausland' ? 'Ausland' : (ev.canton || null),
          schedule_description: ev.schedule_description,
          max_participants: parseInt(ev.max_participants, 10) || 0
        };

        if (ev.id) {
          const { error: updateEventError } = await supabaseAdmin
            .from('course_events')
            .update(eventPayload)
            .eq('id', ev.id)
            .eq('course_id', activeCourseId);

          if (updateEventError) return res.status(500).json({ error: updateEventError.message });
        } else {
          const { error: insertEventError } = await supabaseAdmin
            .from('course_events')
            .insert(eventPayload);

          if (insertEventError) return res.status(500).json({ error: insertEventError.message });
        }
      }

      const { error: deleteAssignmentsError } = await supabaseAdmin
        .from('course_category_assignments')
        .delete()
        .eq('course_id', activeCourseId);

      if (deleteAssignmentsError) {
        return res.status(500).json({ error: deleteAssignmentsError.message });
      }

      const sanitizedCategories = Array.isArray(categories)
        ? categories
            .filter(cat => cat && cat.level3_id != null)
            .map((cat, index) => ({
              course_id: activeCourseId,
              level3_id: cat.level3_id,
              level4_id: cat.level4_id || null,
              is_primary: typeof cat.is_primary === 'boolean' ? cat.is_primary : index === 0
            }))
        : [];

      if (sanitizedCategories.length > 0) {
        const { error: insertAssignmentsError } = await supabaseAdmin
          .from('course_category_assignments')
          .insert(sanitizedCategories);

        if (insertAssignmentsError) {
          return res.status(500).json({ error: insertAssignmentsError.message });
        }
      }

      // Save course_locations for lead/flex courses (service role bypasses RLS).
      // Requires an explicit bookingType: without it a payload that simply omits
      // the field would delete every saved Standort and insert nothing back.
      if (bookingType !== '' && bookingType !== 'platform' && Array.isArray(locations)) {
        const locationsForPersistence = locationMode === 'events'
          ? sanitizedEvents
              .filter(ev => ev.type === 'presence' && ev.canton)
              .reduce((unique, ev) => {
                const key = `${ev.street?.trim() || ''}|${ev.city?.trim() || ''}|${ev.canton}`;
                if (!unique.some(location => location._key === key)) {
                  unique.push({
                    _key: key,
                    type: 'presence',
                    street: ev.street,
                    city: ev.city,
                    canton: ev.canton
                  });
                }
                return unique;
              }, [])
              .map(({ _key, ...location }) => location)
          : locations;

        const { error: deleteLocError } = await supabaseAdmin
          .from('course_locations')
          .delete()
          .eq('course_id', activeCourseId);

        if (deleteLocError) {
          return res.status(500).json({ error: deleteLocError.message });
        }

        if (locationsForPersistence.length > 0) {
          const locationPayloads = locationsForPersistence.map((loc, i) => ({
            course_id: activeCourseId,
            location_type: loc.type,
            street: loc.type === 'presence' ? (loc.street?.trim() || null)
                  : loc.type === 'ausland' ? (loc.location_abroad?.trim() || null) : null,
            city: loc.type === 'presence' ? (loc.city?.trim() || null) : null,
            canton: loc.type === 'presence' ? (loc.canton || null) : (loc.type === 'ausland' ? 'Ausland' : null),
            sort_order: i
          }));

          const { error: insertLocError } = await supabaseAdmin
            .from('course_locations')
            .insert(locationPayloads);

          if (insertLocError) {
            return res.status(500).json({ error: insertLocError.message });
          }
        }
      }

      // Re-apply the format fields after the related course data has been
      // synchronized. Return the persisted row so the admin UI can replace
      // its stale list item with the database result immediately.
      const formatPatch = {};
      if (Object.prototype.hasOwnProperty.call(course, 'privat_kursart')) {
        formatPatch.privat_kursart = course.privat_kursart || null;
      }
      if (Object.prototype.hasOwnProperty.call(course, 'kinder_kursart')) {
        formatPatch.kinder_kursart = course.kinder_kursart || null;
      }
      if (Object.keys(formatPatch).length > 0) {
        const { error: formatError } = await supabaseAdmin
          .from('courses')
          .update(formatPatch)
          .eq('id', activeCourseId);

        if (formatError) return res.status(500).json({ error: formatError.message });
      }

      const { data: savedCourse, error: savedCourseError } = await supabaseAdmin
        .from('courses')
        .select('*')
        .eq('id', activeCourseId)
        .single();

      if (savedCourseError) return res.status(500).json({ error: savedCourseError.message });

      // Return the same related data that the dashboard query uses. The
      // editor callback replaces the in-memory course with this response;
      // returning only the courses row made an immediate re-open fall back to
      // "Feste Standorte" until a full dashboard reload fetched the joins.
      const [{ data: savedEvents, error: savedEventsError }, { data: savedLocations, error: savedLocationsError }] = await Promise.all([
        supabaseAdmin
          .from('course_events')
          .select('*, bookings(count)')
          .eq('course_id', activeCourseId),
        supabaseAdmin
          .from('course_locations')
          .select('*')
          .eq('course_id', activeCourseId)
      ]);

      if (savedEventsError) return res.status(500).json({ error: savedEventsError.message });
      if (savedLocationsError) return res.status(500).json({ error: savedLocationsError.message });

      return res.status(200).json({
        ok: true,
        courseId: activeCourseId,
        course: {
          ...savedCourse,
          course_events: savedEvents || [],
          course_locations: savedLocations || []
        }
      });
    }

    // ============================================
    // ACTION: delete-course - Delete a course as admin
    // ============================================
    if (action === 'delete-course') {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const { userId, courseId } = parseBody(req);

      if (!userId || !isValidUUID(userId) || !courseId) {
        return res.status(400).json({ error: 'Missing userId or courseId' });
      }

      const { course: existingCourse, error: existingCourseError } = await getOwnedCourse(supabaseAdmin, courseId);
      if (existingCourseError || !existingCourse) {
        return res.status(404).json({ error: 'Kurs nicht gefunden' });
      }
      if (existingCourse.user_id !== userId) {
        return res.status(403).json({ error: 'Kurs gehört nicht zum impersonierten Anbieter' });
      }

      const imageUrl = existingCourse.image_url;

      const { error } = await supabaseAdmin
        .from('courses')
        .delete()
        .eq('id', courseId);

      if (error) { console.error('admin: Datenbankfehler', error); return res.status(500).json({ error: 'Datenbankfehler' }); }

      // Clean up orphaned image from storage (best-effort)
      if (imageUrl && imageUrl.includes('course-images') && !imageUrl.includes('unsplash.com')) {
        try {
          const { data: otherCourses } = await supabaseAdmin
            .from('courses')
            .select('id')
            .eq('image_url', imageUrl)
            .limit(1);

          if (!otherCourses || otherCourses.length === 0) {
            const match = imageUrl.match(/course-images\/([^?]+)/);
            if (match) {
              await supabaseAdmin.storage.from('course-images').remove([match[1]]);
            }
          }
        } catch (imgErr) {
          console.warn('Image cleanup failed (non-critical):', imgErr.message);
        }
      }

      return res.status(200).json({ ok: true });
    }

    // ============================================
    // ACTION: set-course-status - Update course status as admin
    // ============================================
    if (action === 'set-course-status') {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const { userId, courseId, newStatus } = parseBody(req);

      if (!userId || !isValidUUID(userId) || !courseId || !newStatus) {
        return res.status(400).json({ error: 'Missing userId, courseId or newStatus' });
      }

      const validStatuses = ['draft', 'published'];
      if (!validStatuses.includes(newStatus)) {
        return res.status(400).json({ error: 'Invalid newStatus' });
      }

      const { course: existingCourse, error: existingCourseError } = await getOwnedCourse(supabaseAdmin, courseId);
      if (existingCourseError || !existingCourse) {
        return res.status(404).json({ error: 'Kurs nicht gefunden' });
      }
      if (existingCourse.user_id !== userId) {
        return res.status(403).json({ error: 'Kurs gehört nicht zum impersonierten Anbieter' });
      }
      if (newStatus === 'published') {
        let hasCategory;
        try {
          hasCategory = await hasCompleteStoredCategory(supabaseAdmin, existingCourse);
        } catch (categoryError) {
          console.error('Course category check failed:', categoryError);
          return res.status(500).json({ error: 'Kategorie konnte nicht geprüft werden.' });
        }
        if (!hasCategory) {
          return res.status(422).json({ error: 'Ein Kurs kann erst mit einer vollständigen Kategorie veröffentlicht werden.' });
        }
      }

      const { error } = await supabaseAdmin
        .from('courses')
        .update({ status: newStatus })
        .eq('id', courseId);

      if (error) { console.error('admin: Datenbankfehler', error); return res.status(500).json({ error: 'Datenbankfehler' }); }

      return res.status(200).json({ ok: true });
    }

    // ============================================
    // ACTION: save-profile - Save provider profile fields (impersonation)
    // ============================================
    if (action === 'save-profile') {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const body = parseBody(req);
      const { userId, profileUpdates, syncInstructorName } = body;

      if (!userId || !isValidUUID(userId)) {
        return res.status(400).json({ error: 'Missing or invalid userId' });
      }

      if (!profileUpdates || typeof profileUpdates !== 'object') {
        return res.status(400).json({ error: 'Missing profileUpdates' });
      }

      // Whitelist allowed fields
      const allowedFields = [
        'full_name', 'city', 'canton', 'bio_text', 'certificates',
        'preferred_language', 'website_url', 'additional_locations',
        'logo_url', 'cover_image_url', 'show_email_publicly', 'email', 'lead_email', 'slug'
      ];

      const filtered = {};
      for (const key of allowedFields) {
        if (key in profileUpdates) filtered[key] = profileUpdates[key];
      }

      if (Object.keys(filtered).length === 0) {
        return res.status(400).json({ error: 'No valid fields to update' });
      }

      const { error } = await supabaseAdmin
        .from('profiles')
        .update(filtered)
        .eq('id', userId);

      if (error) { console.error('admin: Datenbankfehler', error); return res.status(500).json({ error: 'Datenbankfehler' }); }

      // Sync instructor_name on all courses if requested
      if (syncInstructorName && filtered.full_name) {
        await supabaseAdmin
          .from('courses')
          .update({ instructor_name: filtered.full_name })
          .eq('user_id', userId);
      }

      return res.status(200).json({ ok: true });
    }

    // ============================================
    // ACTION: upload-profile-image - Upload provider logo or cover image (impersonation)
    // ============================================
    if (action === 'upload-profile-image') {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const body = parseBody(req);
      const { userId, imageBase64, fileName, type } = body;

      if (!userId || !isValidUUID(userId)) {
        return res.status(400).json({ error: 'Missing or invalid userId' });
      }

      if (!imageBase64 || !fileName) {
        return res.status(400).json({ error: 'Missing imageBase64 or fileName' });
      }

      if (!['logo', 'cover'].includes(type)) {
        return res.status(400).json({ error: 'type must be logo or cover' });
      }

      const buffer = Buffer.from(imageBase64, 'base64');
      if (buffer.length > 2 * 1024 * 1024) {
        return res.status(400).json({ error: 'Bild darf maximal 2MB gross sein' });
      }

      const ext = fileName.split('.').pop() || 'jpg';
      const mimeMap = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
      const contentType = mimeMap[ext.toLowerCase()] || 'image/jpeg';
      const storagePath = `providers/${userId}/${type}_${Date.now()}.${ext}`;

      const { error: uploadError } = await supabaseAdmin.storage
        .from('course-images')
        .upload(storagePath, buffer, { upsert: true, contentType });

      if (uploadError) {
        console.error('upload-profile-image storage error:', uploadError);
        return res.status(500).json({ error: 'Upload fehlgeschlagen' });
      }

      const { data: urlData } = supabaseAdmin.storage
        .from('course-images')
        .getPublicUrl(storagePath);

      const fieldName = type === 'logo' ? 'logo_url' : 'cover_image_url';
      const publicUrl = urlData.publicUrl;

      const { error: dbError } = await supabaseAdmin
        .from('profiles')
        .update({ [fieldName]: publicUrl })
        .eq('id', userId);

      if (dbError) {
        console.error('upload-profile-image db error:', dbError);
        return res.status(500).json({ error: 'Profil-Update fehlgeschlagen' });
      }

      return res.status(200).json({ ok: true, publicUrl });
    }

    // ============================================
    // ACTION: set-course-prio - Toggle course prio flag (impersonation)
    // ============================================
    if (action === 'set-course-prio') {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const body = parseBody(req);
      const { userId, courseId, isPrio } = body;

      if (!userId || !isValidUUID(userId) || !courseId) {
        return res.status(400).json({ error: 'Missing userId or courseId' });
      }

      const { course, error: courseError } = await getOwnedCourse(supabaseAdmin, courseId);
      if (courseError || !course) {
        return res.status(404).json({ error: 'Kurs nicht gefunden' });
      }
      if (course.user_id !== userId) {
        return res.status(403).json({ error: 'Kurs gehört nicht zum impersonierten Anbieter' });
      }

      const { error } = await supabaseAdmin
        .from('courses')
        .update({ is_prio: !!isPrio })
        .eq('id', courseId);

      if (error) { console.error('admin: Datenbankfehler', error); return res.status(500).json({ error: 'Datenbankfehler' }); }

      return res.status(200).json({ ok: true });
    }

    // ============================================
    // ACTION: user-data - Get dashboard data for a specific user (impersonation)
    // ============================================
    if (action === 'user-data') {
      if (req.method !== 'GET') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const userId = req.query.userId;
      if (!userId || !isValidUUID(userId)) {
        return res.status(400).json({ error: 'Missing or invalid userId' });
      }

      // The dashboard can be viewed by an admin on behalf of a provider.
      // Load that provider's complete course list as part of the same
      // privileged, admin-only response so draft courses are available in
      // the impersonated "Meine Kurse" view as well.
      const { data: courses } = await supabaseAdmin
        .from('courses')
        .select('*, course_events(*, bookings(count)), course_locations(*)')
        .eq('user_id', userId);

      // Fetch bookings
      const { data: bookings } = await supabaseAdmin
        .from('bookings')
        .select('*, courses(*), course_events(*)')
        .eq('user_id', userId)
        .eq('status', 'confirmed');

      // Fetch saved courses
      const { data: savedRaw } = await supabaseAdmin
        .from('saved_courses')
        .select('course_id')
        .eq('user_id', userId);

      let savedCourses = [];
      if (savedRaw && savedRaw.length > 0) {
        const courseIds = savedRaw.map(s => s.course_id);
        const { data: courses } = await supabaseAdmin
          .from('courses')
          .select('*')
          .in('id', courseIds);
        savedCourses = courses || [];
      }

      // Fetch teacher earnings (individual bookings, same format as fetchTeacherEarnings in App.jsx)
      const { data: userCourses } = await supabaseAdmin
        .from('courses')
        .select('id, title, price')
        .eq('user_id', userId);

      let earnings = [];
      if (userCourses && userCourses.length > 0) {
        const courseIds = userCourses.map(c => c.id);
        const { data: courseBookings } = await supabaseAdmin
          .from('bookings')
          .select('*, profiles!user_id(full_name, email)')
          .in('course_id', courseIds);

        // If the join fails, try without it
        let bookingsList = courseBookings;
        if (!bookingsList) {
          const { data: fallback } = await supabaseAdmin
            .from('bookings')
            .select('*')
            .in('course_id', courseIds);
          bookingsList = fallback || [];
        }

        earnings = (bookingsList || []).map(booking => {
          const course = userCourses.find(c => c.id === booking.course_id);
          return {
            id: booking.id,
            courseTitle: course?.title || 'Unknown',
            studentName: booking.profiles?.full_name || 'Guest Student',
            price: course?.price || 0,
            payout: (course?.price || 0) * 0.85,
            isPaidOut: booking.is_paid || false,
            date: new Date(booking.created_at).toLocaleDateString()
          };
        });
      }

      // This response contains mutable impersonated dashboard data. Never let
      // a preview/CDN cache replay the course metadata from before an admin
      // save.
      if (typeof res.setHeader === 'function') {
        res.setHeader('Cache-Control', 'private, no-store, max-age=0');
      }
      return res.status(200).json({
        courses: courses || [],
        bookings: (bookings || []).map(b => ({
          id: b.id,
          course_id: b.course_id,
          course: b.courses,
          event_id: b.event_id,
          event: b.course_events
        })).filter(b => b.course),
        savedCourses,
        earnings
      });
    }

    // ============================================
    // ACTION: box-data - Kurs-in-a-Box-Daten eines Users (impersonation)
    // ============================================
    // Kursleitungs-Profil, eigene Live-Kurse (inkl. Empfehlungscode für den
    // persönlichen Link) und deren Reservierungen. Der Empfehlungscode ist für
    // Browser-Abfragen gesperrt und nur per Service-Rolle lesbar; deshalb lädt
    // der Admin die Daten hier statt über get_my_box_course_ref_codes()
    // (das nur die eigenen Kurse der angemeldeten Person kennt).
    if (action === 'box-data') {
      if (req.method !== 'GET') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const userId = req.query.userId;
      if (!userId || !isValidUUID(userId)) {
        return res.status(400).json({ error: 'Missing or invalid userId' });
      }
      if (typeof res.setHeader === 'function') {
        res.setHeader('Cache-Control', 'private, no-store, max-age=0');
      }

      const { data: tutor, error: tutorError } = await supabaseAdmin
        .from('tutor_profiles')
        .select(ADMIN_BOX_TUTOR_COLUMNS)
        .eq('user_id', userId)
        .maybeSingle();
      if (tutorError) {
        console.error('[admin] box-data tutor failed', { code: tutorError.code || null });
        return res.status(500).json({ error: 'Kurs-in-a-Box-Daten konnten nicht geladen werden' });
      }
      if (!tutor) {
        return res.status(200).json({ tutor: null, courses: [], bookings: [] });
      }

      const { data: courses, error: coursesError } = await supabaseAdmin
        .from('box_courses')
        .select(`${ADMIN_BOX_COURSE_COLUMNS}, byos_ref_code`)
        .eq('tutor_id', tutor.id)
        .order('start_at', { ascending: true });
      if (coursesError) {
        console.error('[admin] box-data courses failed', { code: coursesError.code || null });
        return res.status(500).json({ error: 'Kurs-in-a-Box-Daten konnten nicht geladen werden' });
      }

      const courseIds = (courses || []).map((c) => c.id);
      let bookings = [];
      if (courseIds.length > 0) {
        const { data: bookingRows, error: bookingsError } = await supabaseAdmin
          .from('box_bookings')
          .select(ADMIN_BOX_BOOKING_COLUMNS)
          .in('course_id', courseIds)
          .order('created_at', { ascending: true });
        if (bookingsError) {
          console.error('[admin] box-data bookings failed', { code: bookingsError.code || null });
          return res.status(500).json({ error: 'Kurs-in-a-Box-Daten konnten nicht geladen werden' });
        }
        bookings = bookingRows || [];
      }

      return res.status(200).json({ tutor, courses: courses || [], bookings });
    }

    // ============================================
    // ACTION: set-expiry - Set user package expiry date
    // ============================================
    if (action === 'set-expiry') {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
      }

      const { userId, package_expires_at } = parseBody(req);

      if (!userId) {
        return res.status(400).json({ error: 'Missing userId' });
      }

      if (!isValidUUID(userId)) {
        return res.status(400).json({ error: 'Invalid userId format' });
      }

      // Validate and normalise date if provided
      let expiresAt = null;
      if (package_expires_at) {
        const parsed = new Date(package_expires_at);
        if (isNaN(parsed.getTime())) {
          return res.status(400).json({ error: 'Ungültiges Datumsformat für package_expires_at' });
        }
        expiresAt = parsed.toISOString();
      }

      const { data, error } = await supabaseAdmin
        .from('profiles')
        .update({ package_expires_at: expiresAt })
        .eq('id', userId)
        .select('package_expires_at')
        .single();

      if (error) { console.error('admin: Datenbankfehler', error); return res.status(500).json({ error: 'Datenbankfehler' }); }

      return res.status(200).json({ data });
    }

    // Unknown action
    return res.status(400).json({ error: 'Unknown action. Use: profiles, set-tier, set-verify, set-expiry, save-course, delete-course, set-course-status, user-data, or box-data' });

  } catch (error) {
    console.error('Admin API error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

