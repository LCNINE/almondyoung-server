import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { TakeOverDraftDto } from './take-over-draft.dto';

describe('TakeOverDraftDto', () => {
  it('화면에서 본 작성자나, 작성자가 없었다는 null 을 받는다', async () => {
    const seen = { expectedOwnerId: '019ff088-3f26-74ae-a6b2-b8180bc5a22b' };

    expect(await validate(plainToInstance(TakeOverDraftDto, seen))).toEqual([]);
    expect(await validate(plainToInstance(TakeOverDraftDto, { expectedOwnerId: null }))).toEqual([]);
  });

  it('본 작성자를 보내지 않거나 형식이 다르면 거절한다', async () => {
    expect((await validate(plainToInstance(TakeOverDraftDto, {}))).length).toBeGreaterThan(0);
    expect((await validate(plainToInstance(TakeOverDraftDto, { expectedOwnerId: 'me' }))).length).toBeGreaterThan(0);
  });
});
