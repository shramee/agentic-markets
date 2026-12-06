/** Shown while the marketplace index reads the chain for the first time. */
export function CatchingUp({ what }: { what: string }) {
  return (
    <div className="notice" role="status">
      <strong>The marketplace index is catching up.</strong> {what} appear here as soon as it has read the chain. This page checks again every few seconds.
    </div>
  );
}
