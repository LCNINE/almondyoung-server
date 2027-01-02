export function OldValue({ children }: { children: string }) {
  return (
    <span className="block text-xs font-normal text-gray-500">
      <span className="sr-only">이전 값 </span>
      <s>{children}</s>
    </span>
  );
}
