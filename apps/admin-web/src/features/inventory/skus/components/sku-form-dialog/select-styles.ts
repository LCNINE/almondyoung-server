import { cn } from '@/lib/utils/cn';
import {
  SELECT_CHIP,
  SMALL_BUTTON,
} from '@/features/order/matching/components/mockup-styles';

export const SELECT = cn(SELECT_CHIP, 'h-[30px] text-[13px]');

export const CREATE_LINK = cn(
  SMALL_BUTTON,
  'inline-flex h-[30px] shrink-0 items-center no-underline'
);

export type SelectProps = {
  id: string;
  value: string;
  emptyLabel: string;
  onChange: (value: string) => void;
};
