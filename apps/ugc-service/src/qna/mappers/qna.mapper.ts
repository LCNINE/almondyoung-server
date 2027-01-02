import { AnswerResponseDto } from '../dto/answer-response.dto';
import { AnswerRevisionResponseDto } from '../dto/answer-revision-response.dto';
import { QuestionResponseDto } from '../dto/question-response.dto';
import { type AnswerEntity, type AnswerRevisionEntity, type QuestionWithDetailsEntity } from '../types';

export class QnaMapper {
  static toQuestionResponse(
    entity: QuestionWithDetailsEntity,
    options?: { hideSecret?: boolean },
  ): QuestionResponseDto {
    const isHidden = options?.hideSecret && entity.isSecret;

    return {
      id: entity.id,
      userId: entity.userId,
      nickname: isHidden ? '' : entity.nickname,
      productId: entity.productId ?? null,
      category: entity.category ?? null,
      subCategory: entity.subCategory ?? null,
      orderId: isHidden ? null : (entity.orderId ?? null),
      orderDisplayId: isHidden ? null : (entity.orderDisplayId ?? null),
      orderLineItemIds: isHidden ? [] : entity.orderLineItemIds,
      title: isHidden ? '비밀글입니다.' : entity.title,
      content: isHidden ? '' : entity.content,
      isSecret: entity.isSecret,
      status: entity.status,
      deletedAt: entity.deletedAt?.toISOString() ?? null,
      mediaFileIds: isHidden ? [] : entity.mediaFileIds,
      answer: entity.answer ? QnaMapper.toAnswerResponse(entity.answer) : null,
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString(),
    };
  }

  static toAnswerResponse(entity: AnswerEntity): AnswerResponseDto {
    return {
      id: entity.id,
      questionId: entity.questionId,
      adminUserId: entity.adminUserId,
      content: entity.content,
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString(),
    };
  }

  static toAnswerRevisionResponse(entity: AnswerRevisionEntity): AnswerRevisionResponseDto {
    return {
      id: entity.id,
      adminUserId: entity.adminUserId,
      content: entity.content,
      writtenAt: entity.writtenAt.toISOString(),
    };
  }
}
