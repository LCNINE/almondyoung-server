export function BlockedNote({ reason }: { reason: string | null }) {
  return (
    reason && (
      <p role="alert" className="text-sm font-semibold">
        {reason}
      </p>
    )
  );
}
