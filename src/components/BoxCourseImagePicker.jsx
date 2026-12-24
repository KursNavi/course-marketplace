import React, { useState } from 'react';
import { Check, Images, Loader, Upload, X } from 'lucide-react';
import { DEFAULT_COURSE_IMAGE } from '../lib/imageUtils';
import { loadBoxImageLibrary, uploadBoxCourseImage } from '../lib/boxCourseImages';

/**
 * Kursbild für Kurs-in-a-Box: «Bild hochladen» oder «Aus Bibliothek wählen».
 * Ohne Auswahl bleibt das Standardbild. In der Bibliothek wird bewusst nichts
 * gelöscht — die Bilder können auch zu Verzeichnis-Kursen gehören.
 */
export default function BoxCourseImagePicker({ value, onChange, userId, tutorId }) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [library, setLibrary] = useState(null);
  const [libraryOpen, setLibraryOpen] = useState(false);

  const onFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError('');
    setUploading(true);
    try {
      onChange(await uploadBoxCourseImage(file));
    } catch (err) {
      setError(err?.message || 'Das Bild konnte nicht hochgeladen werden. Bitte versuche es erneut.');
    } finally {
      setUploading(false);
    }
  };

  const openLibrary = async () => {
    setLibraryOpen(true);
    if (library) return;
    setLibrary(await loadBoxImageLibrary({ userId, tutorId }));
  };

  return (
    <div data-testid="box-image-picker">
      <div className="flex flex-col items-start gap-4 rounded-xl border border-dashed border-gray-300 p-4 sm:flex-row sm:items-center">
        <div className="relative shrink-0">
          <img
            src={value || DEFAULT_COURSE_IMAGE}
            alt="Kursbild-Vorschau"
            className="h-20 w-32 rounded-lg object-cover shadow-sm"
            data-testid="box-image-preview"
          />
          {!value && <span className="absolute -right-1 -top-1 rounded-full bg-gray-500 px-1.5 py-0.5 text-[10px] font-bold text-white">Standard</span>}
        </div>
        <div className="flex flex-wrap gap-3">
          <input
            type="file"
            id="box-image-input"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            data-testid="box-image-input"
            onClick={(e) => { e.currentTarget.value = ''; }}
            onChange={onFile}
          />
          <label htmlFor="box-image-input" className={`inline-flex cursor-pointer items-center gap-2 rounded-full border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:border-gray-400 hover:bg-gray-100 ${uploading ? 'pointer-events-none opacity-60' : ''}`}>
            {uploading ? <Loader className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {uploading ? 'Wird hochgeladen …' : 'Bild hochladen'}
          </label>
          <button type="button" onClick={openLibrary} className="inline-flex items-center gap-2 rounded-full border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:border-gray-400 hover:bg-gray-100" data-testid="box-image-library-open">
            <Images className="h-4 w-4" /> Aus Bibliothek wählen
          </button>
          {value && (
            <button type="button" onClick={() => onChange('')} className="text-sm font-medium text-gray-500 hover:text-primary">
              Standardbild verwenden
            </button>
          )}
        </div>
      </div>
      <p className="mt-1 text-xs text-gray-500">Ein eigenes Bild macht deinen Kurs in Suche und Werbe-Paket deutlich sichtbarer. Ohne Auswahl nutzen wir ein neutrales Standardbild.</p>
      {error && <p className="mt-1 text-sm text-red-600" role="alert">{error}</p>}

      {libraryOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-dark/60 p-4" role="dialog" aria-label="Deine Bilder" data-testid="box-image-library">
          <div className="relative flex max-h-[80vh] w-full max-w-3xl flex-col rounded-2xl bg-white p-6 shadow-2xl">
            <button type="button" onClick={() => setLibraryOpen(false)} className="absolute right-4 top-4 text-gray-400 hover:text-dark" aria-label="Schliessen">
              <X className="h-6 w-6" />
            </button>
            <h3 className="mb-2 text-xl font-bold">Deine Bilder</h3>
            <p className="mb-4 text-sm text-gray-600">Wähle ein Bild, das du schon für einen Kurs verwendet hast.</p>
            <div className="flex-1 overflow-y-auto">
              {library === null ? (
                <div className="flex justify-center py-12"><Loader className="h-8 w-8 animate-spin text-primary" /></div>
              ) : library.length === 0 ? (
                <div className="py-12 text-center text-gray-500">
                  <Images className="mx-auto mb-3 h-12 w-12 opacity-50" />
                  <p>Du hast noch keine Bilder hochgeladen.</p>
                  <p className="mt-1 text-sm">Lade dein erstes Kursbild hoch!</p>
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5">
                  {library.map((url) => (
                    <button
                      key={url}
                      type="button"
                      onClick={() => { onChange(url); setLibraryOpen(false); }}
                      className={`relative aspect-square w-full overflow-hidden rounded-lg border-2 transition hover:opacity-90 ${value === url ? 'border-primary ring-2 ring-primary/30' : 'border-transparent hover:border-gray-300'}`}
                      data-testid="box-image-library-item"
                    >
                      <img src={url} alt="" className="h-full w-full object-cover" />
                      {value === url && (
                        <span className="absolute inset-0 flex items-center justify-center bg-primary/20"><Check className="h-8 w-8 text-primary" /></span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
