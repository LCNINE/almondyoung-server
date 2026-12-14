import { useDeveloperMode } from '../../core/diagnostics/DeveloperModeProvider';
import { Link } from '@tanstack/react-router';
import {
  Search,
  ClipboardCheck,
  ArrowLeftRight,
  PackagePlus,
  ListChecks,
  ClipboardList,
  Undo2,
  Wrench,
  Settings,
} from 'lucide-react';
import { TileGrid, HubTile } from '../../core/design/HubTile';
import { StationHome } from '../../station/home/StationHome';

export function HandheldHome() {
  const developer = useDeveloperMode();
  return (
    <div data-testid="handheld-home" className="space-y-4">
      <StationHome handheld />
      <TileGrid>
        <Link to="/inventory">
          <HubTile icon={Search} label="재고조회" />
        </Link>
        <Link to="/stocktaking">
          <HubTile icon={ClipboardCheck} label="실사" />
        </Link>
        <Link to="/movement">
          <HubTile icon={ArrowLeftRight} label="이동" />
        </Link>
        <Link to="/putaway">
          <HubTile icon={ClipboardList} label="적치" />
        </Link>
        <Link to="/returns/putaway">
          <HubTile icon={Undo2} label="선반 복귀" />
        </Link>
        <Link to="/inbound">
          <HubTile icon={PackagePlus} label="입고/검수" />
        </Link>
        <Link to="/outbound">
          <HubTile icon={ListChecks} label="출고작업" />
        </Link>
        {developer.enabled && (
          <Link to="/diagnostics">
            <HubTile icon={Wrench} label="개발자 진단" />
          </Link>
        )}
        <Link to="/settings">
          <HubTile icon={Settings} label="설정" />
        </Link>
      </TileGrid>
    </div>
  );
}
