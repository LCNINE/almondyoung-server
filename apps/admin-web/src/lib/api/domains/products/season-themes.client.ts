'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';
import type {
  CreateSeasonThemeDto,
  SeasonThemeDto,
  UpdateSeasonThemeDto,
} from '../../../types/dto/products';

const BASE = `${ALMONDYOUNG_API_BASE_URL}/season-themes`;

export const seasonThemesClient = {
  list: async (): Promise<SeasonThemeDto[]> => {
    const response = await client.get(BASE);
    return response.data;
  },

  create: async (dto: CreateSeasonThemeDto): Promise<SeasonThemeDto> => {
    const response = await client.post(BASE, dto);
    return response.data;
  },

  update: async (
    id: string,
    dto: UpdateSeasonThemeDto
  ): Promise<SeasonThemeDto> => {
    const response = await client.put(`${BASE}/${id}`, dto);
    return response.data;
  },

  remove: async (id: string): Promise<{ message: string }> => {
    const response = await client.delete(`${BASE}/${id}`);
    return response.data;
  },
};
