'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DictionaryEntryInput,
  KeywordDetailQuery,
  KeywordStatisticsQuery,
  searchAdminApi,
  UpsertKeywordIssueInput,
  ZeroHitKeywordsQuery,
} from '@/lib/api/domains/search';
import { searchQueryKeys } from './query-keys';
import type { PermissionRequirement } from '@/lib/auth/mutation-permission';

export const useKeywordStatistics = (query: KeywordStatisticsQuery) => {
  return useQuery({
    queryKey: searchQueryKeys.keywordStatistics(query),
    queryFn: () => searchAdminApi.getKeywordStatistics(query),
  });
};

export const useZeroHitKeywords = (query: ZeroHitKeywordsQuery) => {
  return useQuery({
    queryKey: searchQueryKeys.zeroHitKeywords(query),
    queryFn: () => searchAdminApi.getZeroHitKeywords(query),
    // 페이지 이동 시 이전 페이지를 유지해 테이블이 깜빡이지 않게 한다
    placeholderData: (previous) => previous,
  });
};

export const useKeywordDetail = (query: KeywordDetailQuery, enabled: boolean) => {
  return useQuery({
    queryKey: searchQueryKeys.keywordDetail(query),
    queryFn: () => searchAdminApi.getKeywordDetail(query),
    enabled: enabled && query.keyword.trim().length > 0,
  });
};

export const useUpsertKeywordIssue = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpsertKeywordIssueInput) => searchAdminApi.upsertKeywordIssue(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: searchQueryKeys.zeroHitKeywordsAll() });
      void queryClient.invalidateQueries({ queryKey: searchQueryKeys.keywordDetailAll() });
    },
  });
};
useUpsertKeywordIssue.permission = ['analytics.keyword.write'] as const satisfies PermissionRequirement;

export const useDictionaryEntries = () => {
  return useQuery({
    queryKey: searchQueryKeys.dictionary(),
    queryFn: () => searchAdminApi.listDictionary(),
  });
};

export const useDictionaryPreview = (terms: string[], enabled: boolean) => {
  return useQuery({
    queryKey: searchQueryKeys.dictionaryPreview(terms),
    queryFn: () => searchAdminApi.previewDictionary(terms),
    enabled: enabled && terms.length > 0,
    // 입력하는 동안 이전 결과를 유지해 목록이 깜빡이지 않게 한다
    placeholderData: (previous) => previous,
  });
};

export const useCreateDictionaryEntry = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: DictionaryEntryInput) => searchAdminApi.createDictionaryEntry(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: searchQueryKeys.dictionary() });
    },
  });
};
useCreateDictionaryEntry.permission = ['analytics.dictionary.write'] as const satisfies PermissionRequirement;

export const useUpdateDictionaryEntry = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: DictionaryEntryInput }) =>
      searchAdminApi.updateDictionaryEntry(id, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: searchQueryKeys.dictionary() });
    },
  });
};
useUpdateDictionaryEntry.permission = ['analytics.dictionary.write'] as const satisfies PermissionRequirement;

export const useDeleteDictionaryEntry = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => searchAdminApi.deleteDictionaryEntry(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: searchQueryKeys.dictionary() });
    },
  });
};
useDeleteDictionaryEntry.permission = ['analytics.dictionary.write'] as const satisfies PermissionRequirement;
