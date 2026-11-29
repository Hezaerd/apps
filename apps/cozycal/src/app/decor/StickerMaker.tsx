import { useState } from 'react';
import type { FormEvent } from 'react';

import type { StickerDrawing } from '../../shared/stickers.ts';
import type { Asset } from '../data/db.ts';
import { drawStickers, keepSticker } from './newStickers.ts';
import type { DrawFailure } from './newStickers.ts';
import { drawingUrl } from './stickers.ts';

type Step =
  | { name: 'asking' }
  | { name: 'drawing' }
  | { name: 'choosing'; drawings: StickerDrawing[] }
  | { name: 'failed'; why: DrawFailure | 'not_kept' };

const TRY_OTHER_WORDS = "Je n'ai pas réussi à dessiner ça. Essaie avec d'autres mots.";
const TRY_LATER = "Ça n'a pas marché. Réessaie dans un instant.";

const MESSAGES: Record<DrawFailure | 'not_kept', string> = {
  bad_prompt: 'Décris ton autocollant en quelques mots.',
  daily_limit: "C'est tout pour aujourd'hui. Tu pourras en créer d'autres demain.",
  refused: TRY_OTHER_WORDS,
  no_sticker: TRY_OTHER_WORDS,
  unavailable: TRY_LATER,
  offline: 'Il faut une connexion pour créer un autocollant.',
  signed_out: 'Connecte-toi dans « Réglages » pour créer des autocollants.',
  not_kept: "Cet autocollant n'a pas pu être ajouté. Essaies-en un autre.",
};

interface StickerMakerProps {
  /** Called with the new sticker once the user has picked one. */
  onKeep: (asset: Asset) => void;
  onClose: () => void;
}

/** The user describes a sticker, gets a few drawings in the style of the starter set, and picks. */
export function StickerMaker({ onKeep, onClose }: StickerMakerProps) {
  const [prompt, setPrompt] = useState('');
  const [step, setStep] = useState<Step>({ name: 'asking' });

  async function draw(event: FormEvent) {
    event.preventDefault();
    const words = prompt.trim();
    if (!words || step.name === 'drawing') return;
    setStep({ name: 'drawing' });
    const drawn = await drawStickers(words);
    setStep(
      drawn.ok
        ? { name: 'choosing', drawings: drawn.drawings }
        : { name: 'failed', why: drawn.why },
    );
  }

  async function keep(drawing: StickerDrawing) {
    try {
      onKeep(await keepSticker(drawing));
    } catch {
      setStep({ name: 'failed', why: 'not_kept' });
    }
  }

  return (
    <div className="tray-make">
      <form className="tray-make-form" onSubmit={(event) => void draw(event)}>
        <input
          className="input"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          maxLength={200}
          placeholder="Un petit fantôme, une théière…"
          aria-label="Décris ton autocollant"
          enterKeyHint="go"
        />
        <button
          type="submit"
          className="button"
          disabled={step.name === 'drawing' || !prompt.trim()}
        >
          {step.name === 'choosing' ? "D'autres idées" : 'Dessiner'}
        </button>
        <button type="button" className="button button-soft" onClick={onClose}>
          Fermer
        </button>
      </form>

      {step.name === 'drawing' && (
        <output className="tray-make-wait">Je dessine trois idées…</output>
      )}

      {step.name === 'choosing' && (
        <fieldset className="tray-make-choices" aria-label="Choisis ton autocollant">
          {step.drawings.map((drawing) => (
            <button
              key={drawing.body}
              type="button"
              className="tray-item"
              aria-label={drawing.label}
              onClick={() => void keep(drawing)}
            >
              <img src={drawingUrl(drawing)} alt="" draggable={false} />
            </button>
          ))}
        </fieldset>
      )}

      <p className="tray-message" role="alert">
        {step.name === 'failed' ? MESSAGES[step.why] : ''}
      </p>
    </div>
  );
}
