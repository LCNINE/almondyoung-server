import { Button } from '@/components/ui/button';

type Props = { children: string; isFetching: boolean; onRetry: () => void };

export function ListProblem({ children, isFetching, onRetry }: Props) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2 text-sm">
      <p className="text-destructive">{children}</p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={isFetching}
        onClick={onRetry}
      >
        다시 불러오기
      </Button>
    </div>
  );
}
