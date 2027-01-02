export function Bar({ w, h = 12, r }: { w: number; h?: number; r?: number }) {
  return (
    <span className="sk" style={{ width: w, height: h, borderRadius: r }} />
  );
}

const WIDTHS = [72, 96, 56, 84, 64];

export function SkeletonTableRows({
  cols,
  rows = 5,
}: {
  cols: number;
  rows?: number;
}) {
  return Array.from({ length: rows }, (_, i) => (
    <tr key={i} aria-hidden="true">
      {Array.from({ length: cols }, (_, k) => (
        <td key={k}>
          <Bar w={WIDTHS[(i + k) % WIDTHS.length]} />
        </td>
      ))}
    </tr>
  ));
}
