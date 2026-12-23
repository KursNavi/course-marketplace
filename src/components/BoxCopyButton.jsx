import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyText } from '../lib/copyText';

/** Kopier-Button mit kurzer Bestätigung «Kopiert». */
export default function BoxCopyButton({ text, label = 'Kopieren', copiedLabel = 'Kopiert', className = '', testId }) {
  const [state, setState] = useState('idle');
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const onClick = async () => {
    const ok = await copyText(typeof text === 'function' ? text() : text);
    setState(ok ? 'copied' : 'failed');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 2500);
  };

  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      className={`inline-flex items-center justify-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition ${
        state === 'copied' ? 'bg-emerald-600 text-white' : 'bg-dark text-white hover:bg-black'
      } ${className}`}
    >
      {state === 'copied' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
      <span aria-live="polite">{state === 'copied' ? copiedLabel : state === 'failed' ? 'Bitte manuell kopieren' : label}</span>
    </button>
  );
}
