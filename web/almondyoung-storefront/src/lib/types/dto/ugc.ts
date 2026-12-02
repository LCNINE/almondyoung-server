import {
  ReviewRatingFilter,
  ReviewSortOption,
  ReviewTypeOption,
  QnaSortOption,
  QnaAnswerStatusFilter,
} from "../common/filter"

// ─── Reviews ───

interface ReviewResponseDto {
  id: string
  userId: string | null
  legacy_author_name: string | null // 레거시 데이터의 마스킹된 작성자명
  productId: string
  rating: number
  content: string
  mediaFileIds: string[]
  status: string
  helpfulCount: number
  likeCount: number
  dislikeCount: number
  adminComment: CommentResponseDto | null
  /** 확정된 주간 베스트 리뷰. 상품 리뷰 목록에서만 채워진다 */
  isBest?: boolean
  createdAt: string
  updatedAt: string
}

interface CreateReviewDto {
  eligibilityId: string
  productId: string
  rating: number // 1~5
  content: string
  mediaFileIds?: string[] // 최대 5개
}

interface UpdateReviewDto {
  rating?: number // 1~5
  content?: string
  mediaFileIds?: string[] // 최대 5개
}

interface ReviewListQueryDto {
  productId: string
  rating?: ReviewRatingFilter
  sort?: ReviewSortOption
  type?: ReviewTypeOption
  page?: number
  limit?: number
}

interface MyReviewListQueryDto {
  productId?: string
  sort?: ReviewSortOption
  page?: number
  limit?: number
}

interface ToggleReactionDto {
  type: "helpful" | "like" | "dislike"
}

interface ToggleReactionResponseDto {
  marked: boolean
  count: number
}

interface RatingSummaryResponseDto {
  productId: string
  averageRating: number
  totalCount: number
  ratingDistribution: Record<number, number>
}

interface CreateCommentDto {
  content: string
}

interface CommentResponseDto {
  id: string
  reviewId: string
  adminUserId: string
  content: string
  createdAt: string
  updatedAt: string
}

// ─── Review Eligibility ───

interface ReviewEligibilityResponseDto {
  id: string
  userId: string
  productId: string
  orderId: string
  orderLineId: string
  eligibleAt: string
  consumedAt: string | null
  consumedByReviewId: string | null
  createdAt: string
  expiresAt: string
}

type EligibilityStatus = "available" | "consumed"

interface ReviewEligibilityListQueryDto {
  productId?: string
  orderId?: string
  status?: EligibilityStatus
  page?: number
  limit?: number
}

// ─── Reward Policy ───

type ReviewRewardType = "TEXT" | "PHOTO"

type ReviewRewardKind = "POINT_FIXED" | "POINT_RATE" | "BADGE"

interface RewardPolicyResponseDto {
  reviewType: ReviewRewardType
  /** 보상 종류. 관리자가 규칙을 켜지 않았으면 이 목록 자체가 비어 있다 */
  rewardKind: ReviewRewardKind
  /** 정액이면 지급액. 정률·BADGE 는 금액을 하나로 말할 수 없어 null 이다 */
  rewardAmount: number | null
  ratePercent: number | null
  maxAmount: number | null
  minContentLength: number
  minMediaCount: number
  /** 별점 조건. null 이면 조건 없음 */
  minRating: number | null
  /** 「N 번째 리뷰마다」 조건. null 이면 매번 */
  everyNthReview: number | null
  expiresInDays: number | null
}

// ─── Q&A ───

type QuestionStatus = "active" | "answered"

type QuestionCategory =
  | "product"
  | "delivery"
  | "order"
  | "exchange"
  | "account"
  | "etc"

interface QuestionResponseDto {
  id: string
  userId: string
  nickname: string
  productId: string | null
  category: QuestionCategory | null
  subCategory: string | null
  orderId: string | null
  orderDisplayId: number | null
  orderLineItemIds: string[]
  title: string
  content: string
  isSecret: boolean
  status: QuestionStatus
  mediaFileIds: string[]
  answer: AnswerResponseDto | null
  createdAt: string
  updatedAt: string
}

interface AnswerResponseDto {
  id: string
  questionId: string
  adminUserId: string
  content: string
  createdAt: string
  updatedAt: string
}

interface CreateQuestionDto {
  nickname: string
  productId?: string
  category?: QuestionCategory
  subCategory?: string
  orderId?: string
  orderDisplayId?: number
  orderLineItemIds?: string[]
  title: string
  content: string
  isSecret?: boolean
  mediaFileIds?: string[]
}

interface UpdateQuestionDto {
  title?: string
  content?: string
  isSecret?: boolean
  mediaFileIds?: string[]
}

interface QuestionListQueryDto {
  productId?: string
  category?: QuestionCategory
  sort?: QnaSortOption
  answerStatus?: QnaAnswerStatusFilter
  excludeSecret?: boolean
  mineOnly?: boolean
  page?: number
  limit?: number
}

interface MyQuestionListQueryDto {
  category?: QuestionCategory
  sort?: QnaSortOption
  page?: number
  limit?: number
}

interface CreateAnswerDto {
  content: string
}

interface QnaSummaryResponseDto {
  productId: string
  totalCount: number
  answeredCount: number
  unansweredCount: number
}

export type {
  ReviewResponseDto,
  CreateReviewDto,
  UpdateReviewDto,
  ReviewListQueryDto,
  MyReviewListQueryDto,
  ToggleReactionDto,
  ToggleReactionResponseDto,
  RatingSummaryResponseDto,
  CreateCommentDto,
  CommentResponseDto,
  QuestionResponseDto,
  AnswerResponseDto,
  CreateQuestionDto,
  UpdateQuestionDto,
  QuestionListQueryDto,
  MyQuestionListQueryDto,
  CreateAnswerDto,
  QuestionStatus,
  QuestionCategory,
  QnaSummaryResponseDto,
  RewardPolicyResponseDto,
  ReviewRewardType,
  ReviewEligibilityResponseDto,
  EligibilityStatus,
  ReviewEligibilityListQueryDto,
}
