import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { enforcedPermissionProvidersForTesting, PermissionGuard } from '@app/authorization';
import { InteriorTourCategoriesController } from './interior-tour-categories.controller';
import { InteriorToursController } from './interior-tours.controller';

type Controller = typeof InteriorToursController | typeof InteriorTourCategoriesController;

function contextFor(controller: Controller, handler: string, user?: unknown): ExecutionContext {
  const prototype = controller.prototype as unknown as Record<string, () => void>;

  return {
    getType: () => 'http',
    getHandler: () => prototype[handler],
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => ({ user, headers: {}, cookies: {} }) }),
  } as unknown as ExecutionContext;
}

describe('인테리어 컨트롤러 접근 제어', () => {
  const permissionGuard = enforcedPermissionProvidersForTesting()
    .map((provider): unknown => ('useValue' in provider ? (provider.useValue as unknown) : undefined))
    .find((value): value is PermissionGuard => value instanceof PermissionGuard);

  if (!permissionGuard) {
    throw new Error('PermissionGuard provider missing');
  }

  const publicRoutes: [Controller, string][] = [
    [InteriorToursController, 'listPublic'],
    [InteriorToursController, 'getPublic'],
    [InteriorTourCategoriesController, 'list'],
  ];

  const writeRoutes: [Controller, string][] = [
    [InteriorToursController, 'create'],
    [InteriorToursController, 'reorder'],
    [InteriorToursController, 'update'],
    [InteriorToursController, 'remove'],
    [InteriorTourCategoriesController, 'save'],
  ];

  const readRoutes: [Controller, string][] = [[InteriorToursController, 'list']];

  it.each(publicRoutes)('공개 라우트 %p.%s 는 로그인 없이 열린다', (controller, handler) => {
    expect(permissionGuard.canActivate(contextFor(controller, handler))).toBe(true);
  });

  it.each([...writeRoutes, ...readRoutes])('%p.%s 는 비로그인 방문자에게 막힌다', (controller, handler) => {
    expect(() => permissionGuard.canActivate(contextFor(controller, handler))).toThrow(UnauthorizedException);
  });

  it.each(writeRoutes)('쓰기 라우트 %p.%s 는 인턴에게 막히고 관리자에게 열린다', (controller, handler) => {
    expect(() => permissionGuard.canActivate(contextFor(controller, handler, { roles: ['intern'] }))).toThrow(
      ForbiddenException,
    );
    expect(permissionGuard.canActivate(contextFor(controller, handler, { roles: ['admin'] }))).toBe(true);
  });

  it.each(readRoutes)('조회 라우트 %p.%s 는 인턴에게 열린다', (controller, handler) => {
    expect(permissionGuard.canActivate(contextFor(controller, handler, { roles: ['intern'] }))).toBe(true);
  });
});
