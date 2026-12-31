/**
 * Kurs-in-a-Box: Foto der Kursleitung hochladen (Assistent und Profil-Tab im
 * Dashboard). Der Server speichert es öffentlich und setzt
 * tutor_profiles.photo_url — es erscheint auf /k/<slug> unter «Deine Kursleitung».
 */
import { supabase } from './supabase';

/** Foto verkleinern und über den Server hochladen (öffentlich auf /k/<slug>). */
export async function uploadTutorPhoto(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Bitte ein Foto als JPG, PNG oder WebP wählen.');
  const { default: imageCompression } = await import('browser-image-compression');
  const small = await imageCompression(file, { maxSizeMB: 0.4, maxWidthOrHeight: 600, useWebWorker: true });
  const imageBase64 = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Das Foto konnte nicht gelesen werden.'));
    reader.readAsDataURL(small);
  });
  const { data: { session } } = await supabase.auth.getSession();
  const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
  const response = await fetch('/api/box-course', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
    body: JSON.stringify({ action: 'tutor-photo', imageBase64, fileName: `foto.${ext}` }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || 'Das Foto konnte nicht hochgeladen werden.');
  return data.photo_url;
}
