'use client';

import { ALMONDYOUNG_API_BASE_URL } from '@/const';
import { client } from '../../client';
import type {
  CreateInteriorTourDto,
  InteriorTourCategoryDto,
  InteriorTourCategoryItemDto,
  InteriorTourDto,
  UpdateInteriorTourDto,
} from '../../../types/dto/products';

const TOURS = `${ALMONDYOUNG_API_BASE_URL}/interior-tours`;
const CATEGORIES = `${ALMONDYOUNG_API_BASE_URL}/interior-tour-categories`;

export const interiorToursClient = {
  list: async (): Promise<InteriorTourDto[]> => {
    const response = await client.get(TOURS);

    return response.data;
  },

  listCategories: async (): Promise<InteriorTourCategoryDto[]> => {
    const response = await client.get(CATEGORIES);

    return response.data;
  },

  create: async (dto: CreateInteriorTourDto): Promise<InteriorTourDto> => {
    const response = await client.post(TOURS, dto);

    return response.data;
  },

  update: async (id: string, dto: UpdateInteriorTourDto): Promise<InteriorTourDto> => {
    const response = await client.put(`${TOURS}/${id}`, dto);

    return response.data;
  },

  remove: async (id: string): Promise<void> => {
    await client.delete(`${TOURS}/${id}`);
  },

  reorder: async (ids: string[]): Promise<void> => {
    await client.put(`${TOURS}/order`, { ids });
  },

  saveCategories: async (items: InteriorTourCategoryItemDto[]): Promise<InteriorTourCategoryDto[]> => {
    const response = await client.put(CATEGORIES, { items });

    return response.data;
  },
};
