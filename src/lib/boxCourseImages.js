/**
 * Kurs-in-a-Box: Kursbild hochladen und Bibliothek (Sprint «Praxis-Test»).
 * Gleicher Speicher («course-images») und gleiche Doppel-Erkennung wie das
 * normale Kursformular.
 */
import { supabase } from './supabase';
import {
  computeImageHash,
  getExistingImageByHash,
  getUserCourseImages,
  uploadImageWithHash,
} from './imageUtils';

/** Bild verkleinern wie im normalen Kursformular (max. 1200 px, ~500 KB). */
async function compressCourseImage(file) {
  if (file.size <= 500 * 1024) return file;
  const { default: imageCompression } = await import('browser-image-compression');
  try {
    return await imageCompression(file, { maxSizeMB: 0.5, maxWidthOrHeight: 1200, useWebWorker: true, fileType: 'image/jpeg' });
  } catch {
    return file;
  }
}

/** Neues Bild hochladen (gleicher Speicher und gleiche Doppel-Erkennung wie das Kursformular). */
export async function uploadBoxCourseImage(file) {
  if (!/^image\//.test(file?.type || '')) throw new Error('Bitte ein Bild (JPG, PNG oder WebP) wählen.');
  if (file.size > 15 * 1024 * 1024) throw new Error('Das Bild ist zu gross (max. 15 MB).');
  const small = await compressCourseImage(file);
  const hash = await computeImageHash(small);
  const existing = await getExistingImageByHash(hash);
  return existing || uploadImageWithHash(small, hash);
}

/**
 * Bilder aus der eigenen Bibliothek: aus den Verzeichnis-Kursen (nur lesen)
 * und aus den eigenen Kurs-in-a-Box-Kursen. Doppelte Bilder nur einmal.
 */
export async function loadBoxImageLibrary({ userId, tutorId }) {
  const [directory, box] = await Promise.all([
    userId ? getUserCourseImages(userId).catch(() => []) : [],
    tutorId
      ? supabase.from('box_courses').select('image_url').eq('tutor_id', tutorId)
        .then(({ data }) => data || [], () => [])
      : [],
  ]);
  const urls = [...directory.map((img) => img.url), ...box.map((row) => row.image_url)]
    .filter((url) => typeof url === 'string' && /^https:\/\//i.test(url));
  return [...new Set(urls)];
}
