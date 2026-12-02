interface AppBackgroundProps {
  readonly url: string;
}

/** The decorative picture behind the app. It carries no information and never receives input. */
export function AppBackground({ url }: AppBackgroundProps) {
  return (
    <div className="app-background" aria-hidden="true">
      <img className="app-background__image" src={url} alt="" />
    </div>
  );
}
