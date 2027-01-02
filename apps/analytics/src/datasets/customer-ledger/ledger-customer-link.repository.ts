import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DbService, InjectTypedDb } from '@app/db';
import { DbTx } from '../../db.types';
import { analyticsSchema, ledgerCustomerLinks, ledgerForgottenCodes } from '../../schema';

/**
 * 고객 장부의 짝(`ledger_customer_links`)과 지울 코드(`ledger_forgotten_codes`).
 * 지울 코드는 로컬 대응표에서 이름·번호를 지울 때 읽는다 — 여기에는 코드와 지운 때만 있다.
 */
@Injectable()
export class LedgerCustomerLinkRepository {
  constructor(@InjectTypedDb<typeof analyticsSchema>() private readonly database: DbService<typeof analyticsSchema>) {}

  /** 그 회원의 짝을 지운다. 그 코드를 가리키는 회원이 더 없으면 코드를 지울 코드에 적는다(이미 있으면 시각만 지금으로). 한 트랜잭션이다. */
  async forgetMember(userId: string, tx?: DbTx): Promise<{ customerCode: string | null; forgotten: boolean }> {
    return this.database.run(async (trx) => {
      const [removed] = await trx
        .delete(ledgerCustomerLinks)
        .where(eq(ledgerCustomerLinks.userId, userId))
        .returning({ customerCode: ledgerCustomerLinks.customerCode });
      if (!removed) return { customerCode: null, forgotten: false };
      const { customerCode } = removed;

      // 같은 코드를 쓰던 두 회원의 삭제가 겹치면 서로의 지움이 아직 안 보여 둘 다 «남은 짝 있음» 으로 읽는다.
      // 코드마다 줄을 세워(트랜잭션이 끝나면 풀린다) 뒤에 온 쪽이 앞의 지움을 보고 세게 한다 — 격리 수준이 READ COMMITTED 라 문장마다 새로 본다.
      // 짝 올리기(`scripts/ops/customer-ledger/upsert-links.ts`)는 이 잠금이 아니라 표 잠금으로 줄을 선다 — 위의 삭제가 올리기가 끝나기를 기다린다.
      await trx.execute(
        sql`select pg_advisory_xact_lock(hashtext('ledger_customer_links'), hashtext(${customerCode}))`,
      );

      const [rest] = await trx
        .select({ count: sql<number>`count(*)::int` })
        .from(ledgerCustomerLinks)
        .where(eq(ledgerCustomerLinks.customerCode, customerCode));
      if (!rest) throw new Error('남은 짝을 셌는데 줄이 돌아오지 않았습니다');
      if (rest.count > 0) return { customerCode, forgotten: false };

      await trx
        .insert(ledgerForgottenCodes)
        .values({ customerCode })
        .onConflictDoUpdate({ target: ledgerForgottenCodes.customerCode, set: { forgottenAt: sql`now()` } });
      return { customerCode, forgotten: true };
    }, tx);
  }
}
