import { useState } from 'react';

/** The first character a person would see, uppercased; `?` when there is no name. */
export function initialOf(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const graphemes =
    typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(
          trimmed,
        )
      : null;
  const first = graphemes
    ? graphemes[Symbol.iterator]().next().value?.segment
    : Array.from(trimmed)[0];
  return (first ?? '?').toUpperCase();
}

interface Props {
  readonly name: string;
  /** A picture to show instead of the initial; the initial returns if it cannot be loaded. */
  readonly imageUrl?: string;
}

/** A small round, decorative stand-in for a person. The control that holds it supplies the accessible name. */
export function Avatar({ name, imageUrl }: Props) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showImage = imageUrl !== undefined && imageUrl !== failedUrl;
  return (
    <span className="avatar" aria-hidden="true">
      {showImage ? (
        <img
          className="avatar__image"
          src={imageUrl}
          alt=""
          onError={() => setFailedUrl(imageUrl)}
        />
      ) : (
        initialOf(name)
      )}
    </span>
  );
}
