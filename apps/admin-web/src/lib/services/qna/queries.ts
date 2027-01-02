import { qnaApi } from '@/lib/api/domains/qna';
import { QnaListQuery } from '@/lib/types/dto/qna';
import {
  keepPreviousData,
  useQuery,
  useSuspenseQuery,
} from '@tanstack/react-query';
import { qnaQueryKeys } from './query-keys';

export const useQuestions = (
  query: QnaListQuery,
  { enabled = true }: { enabled?: boolean } = {}
) => {
  return useQuery({
    queryKey: qnaQueryKeys.list(query),
    queryFn: () => qnaApi.getQuestions(query),
    staleTime: 30 * 1000,
    placeholderData: keepPreviousData,
    enabled,
  });
};

export const useQuestion = (id: string) => {
  return useSuspenseQuery({
    queryKey: qnaQueryKeys.question(id),
    queryFn: () => qnaApi.getQuestion(id),
    staleTime: 30 * 1000,
  });
};

export const useDailyQuestionCounts = (from: string, to: string, options: { enabled?: boolean } = {}) => {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: [...qnaQueryKeys.all, 'daily', { from, to }] as const,
    queryFn: () => qnaApi.getDailyCounts(from, to),
    staleTime: 60 * 1000,
  });
};

export const useAnswerRevisions = (questionId: string, enabled: boolean) => {
  return useQuery({
    queryKey: qnaQueryKeys.revisions(questionId),
    queryFn: () => qnaApi.getAnswerRevisions(questionId),
    staleTime: 30 * 1000,
    enabled,
  });
};
