import { applyDecorators } from '@nestjs/common';
import {
  Validate,
  ValidateIf,
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { isCalendarDate, IsCalendarDateConstraint } from '@app/shared';
import { daysBetween } from '../services/stock-event-list';

const MAX_RANGE_DAYS = 92;

const valueOf = (object: object, key: string): unknown => Reflect.get(object, key) ?? undefined;

@ValidatorConstraint({ name: 'datePeriod', async: false })
class DatePeriodConstraint implements ValidatorConstraintInterface {
  validate(_: unknown, args: ValidationArguments): boolean {
    return this.problemOf(args) === null;
  }

  defaultMessage(args: ValidationArguments): string {
    return this.problemOf(args) ?? '';
  }

  private problemOf({ object, property, constraints }: ValidationArguments): string | null {
    const [startKey, endKey] = constraints.map(String);
    const start = valueOf(object, startKey);
    const end = valueOf(object, endKey);
    const value = property === startKey ? start : end;

    if (start === undefined && end === undefined) return '입출고일이나 입력일시 중 하나는 골라 주세요';
    if (value === undefined) return '시작일과 종료일을 함께 골라 주세요';
    if (typeof value !== 'string' || !isCalendarDate(value)) return new IsCalendarDateConstraint().defaultMessage();
    if (property === startKey || typeof start !== 'string' || !isCalendarDate(start)) return null;

    const days = daysBetween(start, value);

    if (days < 0) return '시작일이 종료일보다 늦어요';
    if (days >= MAX_RANGE_DAYS) return `기간은 ${MAX_RANGE_DAYS}일까지 볼 수 있어요`;

    return null;
  }
}

/** 시작일과 종료일은 짝으로만 받고 92일까지다. 둘 다 없으면 isRequired 일 때만 막는다. */
export function PeriodDate(
  startKey: string,
  endKey: string,
  isRequired: (object: object) => boolean = () => false,
): PropertyDecorator {
  return applyDecorators(
    ValidateIf(
      (object: object) =>
        valueOf(object, startKey) !== undefined || valueOf(object, endKey) !== undefined || isRequired(object),
    ),
    Validate(DatePeriodConstraint, [startKey, endKey]),
  );
}
