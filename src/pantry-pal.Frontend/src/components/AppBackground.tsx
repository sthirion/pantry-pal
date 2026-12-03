import { useImagePalette } from '../hooks/useImagePalette';

interface AppBackgroundProps {
  readonly url: string;
}

/** The decorative picture behind the app. It carries no information and never receives input. */
export function AppBackground({ url }: AppBackgroundProps) {
  // Mounted only while the picture is shown, so the colours it lends never outlive it.
  useImagePalette(url);
  return (
    <div className="app-background" aria-hidden="true">
      <img className="app-background__image" src={url} alt="" />
    </div>
  );
}
