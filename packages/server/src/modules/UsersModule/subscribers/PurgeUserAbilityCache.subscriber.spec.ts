import { Ability } from '@casl/ability';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { ClsService } from 'nestjs-cls';
import { events } from '@/common/events/events';
import { PurgeUserAbilityCacheSubscriber } from './PurgeUserAbilityCache.subscriber';
import {
  cacheAbility,
  getCachedAbility,
  purgeTenantAbilities,
} from '@/modules/Roles/TenantAbilities';

describe('PurgeUserAbilityCacheSubscriber', () => {
  const organizationId = 'org-a';
  const systemUserId = 10;

  let clsStore: Record<string, any>;
  let subscriber: PurgeUserAbilityCacheSubscriber;

  beforeEach(() => {
    purgeTenantAbilities(organizationId);
    purgeTenantAbilities('org-b');
    clsStore = { organizationId };
    subscriber = new PurgeUserAbilityCacheSubscriber({
      get: jest.fn((key: string) => clsStore[key]),
    } as any);
  });

  it('purges the ability of the mutated tenant user only', () => {
    const ability = new Ability([]);
    const otherUserAbility = new Ability([]);
    cacheAbility(organizationId, systemUserId, ability);
    cacheAbility(organizationId, 20, otherUserAbility);

    subscriber.purgeAuthorizedUserAbility({
      tenantUser: { systemUserId },
    } as any);

    expect(getCachedAbility(organizationId, systemUserId)).toBeUndefined();
    expect(getCachedAbility(organizationId, 20)).toBe(otherUserAbility);
  });

  it('keeps the ability of the same user in another tenant', () => {
    const ability = new Ability([]);
    const otherTenantAbility = new Ability([]);
    cacheAbility(organizationId, systemUserId, ability);
    cacheAbility('org-b', systemUserId, otherTenantAbility);

    subscriber.purgeAuthorizedUserAbility({
      tenantUser: { systemUserId },
    } as any);

    expect(getCachedAbility('org-b', systemUserId)).toBe(otherTenantAbility);
  });

  it('does nothing when the organization id is missing', () => {
    const ability = new Ability([]);
    cacheAbility(organizationId, systemUserId, ability);
    clsStore.organizationId = undefined;

    expect(() =>
      subscriber.purgeAuthorizedUserAbility({
        tenantUser: { systemUserId },
      } as any),
    ).not.toThrow();
    expect(getCachedAbility(organizationId, systemUserId)).toBe(ability);
  });

  it('purges the ability of somebody who joins, in that company only', () => {
    const otherTenantAbility = new Ability([]);
    const otherUserAbility = new Ability([]);
    cacheAbility(organizationId, systemUserId, new Ability([]));
    cacheAbility(organizationId, 20, otherUserAbility);
    cacheAbility('org-b', systemUserId, otherTenantAbility);

    subscriber.purgeJoinedUserAbility({ user: { id: systemUserId } } as any);

    expect(getCachedAbility(organizationId, systemUserId)).toBeUndefined();
    expect(getCachedAbility(organizationId, 20)).toBe(otherUserAbility);
    expect(getCachedAbility('org-b', systemUserId)).toBe(otherTenantAbility);
  });

  it('keeps every ability when an invited user has no linked account', () => {
    const ability = new Ability([]);
    cacheAbility(organizationId, systemUserId, ability);

    subscriber.purgeAuthorizedUserAbility({
      tenantUser: { systemUserId: null },
    } as any);

    expect(getCachedAbility(organizationId, systemUserId)).toBe(ability);
  });

  it('runs when a user is deleted and when an invitation is accepted', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        PurgeUserAbilityCacheSubscriber,
        { provide: ClsService, useValue: { get: () => organizationId } },
      ],
    }).compile();
    await moduleRef.init();
    const emitter = moduleRef.get(EventEmitter2);

    cacheAbility(organizationId, systemUserId, new Ability([]));
    await emitter.emitAsync(events.tenantUser.onDeleted, {
      tenantUser: { systemUserId },
    });
    expect(getCachedAbility(organizationId, systemUserId)).toBeUndefined();

    cacheAbility(organizationId, systemUserId, new Ability([]));
    await emitter.emitAsync(events.inviteUser.acceptInvite, {
      user: { id: systemUserId },
    });
    expect(getCachedAbility(organizationId, systemUserId)).toBeUndefined();
    await moduleRef.close();
  });
});
