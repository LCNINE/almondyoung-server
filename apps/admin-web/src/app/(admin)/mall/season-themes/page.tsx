import RouteGuard from '@/components/layout/route-guard';
import SeasonThemesTemplate from '@/features/mall/season-themes/template';

export default function SeasonThemesPage() {
  return (
    <RouteGuard screen="/mall/season-themes">
      <div className="flex w-full max-w-[1600px] flex-col gap-y-2 p-3">
        <SeasonThemesTemplate />
      </div>
    </RouteGuard>
  );
}
