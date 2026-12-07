// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
import RouteGuard from '@/components/layout/route-guard';
import WaybillUploadTemplate from '@/features/order/waybill-upload/template';

export default function WaybillUploadPage() {
  return (
    <RouteGuard screen="/order/waybill-upload">
      <WaybillUploadTemplate />
    </RouteGuard>
  );
}
