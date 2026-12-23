import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
} from '@nestjs/websockets';
import type { ExtendedError, Namespace, Socket } from 'socket.io';
import { Logger, UnauthorizedException } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { JsonWebTokenError } from '@nestjs/jwt';
import { events } from '@/common/events/events';
import { AuthSocketAuthorizationService } from '../Auth/commands/AuthSocketAuthorization.service';
import {
  TENANT_SUSPENDED_EVENT,
  type TenantSuspendedPayload,
} from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import {
  LOGIN_ACCESS_CHANGED_EVENT,
  type LoginAccessChangedPayload,
} from '@/modules/ob/Security/Security.constants';
import type {
  ITenantUserDeletedPayload,
  ITenantUserInactivatedPayload,
} from '../UsersModule/Users.types';

/** Names the room shared by dashboards viewing the same workspace. */
function tenantRoom(tenantId: number): string {
  return `tenant:${tenantId}`;
}

/** Names a user's personal notification room across their dashboards. */
function userRoom(userId: number): string {
  return `user:${userId}`;
}

@WebSocketGateway({
  namespace: '/',
  path: '/socket',
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
})
export class SocketGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Namespace;

  private readonly logger = new Logger('SocketGateway');

  constructor(private readonly auth: AuthSocketAuthorizationService) {}

  /** Registers the dashboard authorization middleware. */
  afterInit(server: Namespace) {
    server.use(this.authorizeConnection.bind(this));
    this.logger.log('Socket.IO Gateway initialized');
  }

  /** Assigns rooms from verified membership on each connection and reconnect. */
  private async authorizeConnection(
    client: Socket,
    next: (error?: ExtendedError) => void,
  ): Promise<void> {
    try {
      const { token, organizationId } = client.handshake.auth;
      const { userId, tenantId, expiresAt } = await this.auth.authorize(
        token,
        organizationId,
      );
      client.data.expiresAt = expiresAt;
      client.data.tenantId = tenantId;
      client.data.userId = userId;
      await client.join([userRoom(userId), tenantRoom(tenantId)]);
    } catch (error) {
      if (
        error instanceof UnauthorizedException ||
        error instanceof JsonWebTokenError
      ) {
        return next(new Error('Unauthorized'));
      }
      // A middleware rejection stops Socket.IO retries. A transport close allows backoff.
      this.logger.error(
        'Dashboard connection temporarily unavailable',
        error instanceof Error ? error.name : undefined,
      );
      client.conn.close();
      return next(new Error('Connection unavailable'));
    }
    next();
  }

  /** Reconnects at session expiry so a socket cannot outlive its authorization. */
  handleConnection(client: Socket) {
    // Remember-me sessions can outlast Node's maximum timeout.
    const delay = Math.min(client.data.expiresAt - Date.now(), 2 ** 31 - 1);
    const timer = setTimeout(() => client.conn.close(), delay);
    client.once('disconnect', () => clearTimeout(timer));
    this.logger.log(`Client connected: ${client.id}`);
    void this.dropIfShutOut(client);
  }

  /**
   * Evenbooks: disconnecting doesn't reach a socket that is still being
   * authorized, so a company suspended or a login deactivated in between is
   * checked once more here, where it does. When that can't be read, the client has to connect again.
   */
  private async dropIfShutOut(client: Socket): Promise<void> {
    try {
      if (
        (await this.auth.isSuspended(client.data.tenantId)) ||
        !(await this.auth.isLoginActive(client.data.userId))
      ) {
        client.disconnect(true);
      }
    } catch {
      client.conn.close();
    }
  }

  /** Logs when Socket.IO removes a disconnected dashboard from its rooms. */
  handleDisconnect(client: Socket) {
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  /** Stops delivery to all sessions when a system user loses access. */
  @OnEvent(events.tenantUser.onInactivated)
  @OnEvent(events.tenantUser.onDeleted)
  disconnectUser({
    tenantUser,
  }: ITenantUserDeletedPayload | ITenantUserInactivatedPayload) {
    if (tenantUser.systemUserId) {
      this.server.in(userRoom(tenantUser.systemUserId)).disconnectSockets(true);
    }
  }

  /** Evenbooks: drops every dashboard of a login whose access changed. */
  @OnEvent(LOGIN_ACCESS_CHANGED_EVENT)
  disconnectLogin({ userId }: LoginAccessChangedPayload) {
    this.server.in(userRoom(userId)).disconnectSockets(true);
  }

  /** Evenbooks: drops every dashboard of a company that was suspended. */
  @OnEvent(TENANT_SUSPENDED_EVENT)
  disconnectTenant({ tenantId }: TenantSuspendedPayload) {
    this.server.in(tenantRoom(tenantId)).disconnectSockets(true);
  }

  /** Signals a successful Plaid sync without sending transaction data. */
  emitNewTransactionsData(tenantId: number) {
    this.server.to(tenantRoom(tenantId)).emit('NEW_TRANSACTIONS_DATA');
  }

  // Method to emit SUBSCRIPTION_CHANGED event
  emitSubscriptionChanged() {
    this.server.emit('SUBSCRIPTION_CHANGED');
    this.logger.log('Emitted SUBSCRIPTION_CHANGED event');
  }
  /**
   * Emits a notification event to specific user or broadcasts to all.
   * @param {number | null} userId - Target user ID (null for broadcast)
   * @param {any} notification - Notification payload
   */
  emitNotification(userId: number | null, notification: any) {
    if (userId) {
      // Emit to specific user's room
      this.server.to(userRoom(userId)).emit('NOTIFICATION', notification);
      this.logger.log(`Emitted NOTIFICATION event to user ${userId}`);
    } else {
      // Broadcast to all connected clients
      this.server.emit('NOTIFICATION', notification);
      this.logger.log('Emitted NOTIFICATION event to all users');
    }
  }

  // Method to emit WORKSPACES_CHANGED event
  emitWorkspacesChanged() {
    this.server.emit('WORKSPACES_CHANGED');
    this.logger.log('Emitted WORKSPACES_CHANGED event');
  }
}
