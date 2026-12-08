import { MedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { AuthenticationInput } from '@medusajs/framework/types';
import { MedusaError } from '@medusajs/framework/utils';
import { registerCustomerWorkflow } from '../../../../../workflows/auth/workflows/register-customer-workflow';

type RegisterCustomerInput = {
  email: string;
  first_name?: string;
  last_name?: string;
};

export const POST = async (req: MedusaRequest, res: MedusaResponse) => {
  try {
    const { actor_type, auth_provider } = req.params;

    // actor_type이 customer인 경우
    if (actor_type === 'customer') {
      const body = req.body as RegisterCustomerInput;

      const { result } = await registerCustomerWorkflow(req.scope).run({
        input: {
          authProvider: auth_provider,
          authData: {
            url: req.url,
            headers: req.headers as Record<string, string>,
            query: req.query as Record<string, string>,
            body: req.body as Record<string, string>,
            protocol: req.protocol,
          } as AuthenticationInput,

          customerData: {
            email: body.email,
            first_name: body.first_name || '',
            last_name: body.last_name || '',
            // 신원 키(almond_user_id 등)는 본문을 믿지 않는다. 고객 신원은 SSO 가입(POST /store/customers)에서만 붙는다
            metadata: {},
          },
        },
      });

      return res.status(201).json({
        authIdentity: {
          id: result.authIdentity.id,
        },
        customer: {
          id: result.customer.id,
        },
      });
    }

    // 가입은 고객만 받는다. 관리자 계정은 이 경로로 만들지 않는다.
    return res.status(404).json({ error: 'Not found', type: 'not_found' });
  } catch (error) {
    console.error('Registration 에러:', error);

    // 이미 존재하는 이메일인 경우 409 Conflict로 처리
    if (error.message?.includes('already exists')) {
      return res.status(409).json({
        error: error.message,
        type: 'CONFLICT',
      });
    }

    if (error instanceof MedusaError) {
      return res.status(error.type === MedusaError.Types.INVALID_DATA ? 400 : 500).json({
        error: error.message,
        type: error.type,
      });
    }
    return res.status(500).json({ error: 'Internal server error' });
  }
};
