import { printerFailureText } from './labelPrinter';

/** 인쇄 실패의 현장 문장. 네이티브 원문은 화면에 보이지 않는다. */
export function PrinterFailureDetail({ detail }: { detail: string }) {
  return <span className="block">{printerFailureText(detail)}</span>;
}
