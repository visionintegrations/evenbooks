import { IOrganizationBuildDTO } from '@/modules/Organization/Organization.types';

export interface IWorkspaceCreatedEventPayload {
  tenantId: number;
  organizationId: string;
  userId: number;
  buildDTO: IOrganizationBuildDTO;
}

export const DeleteWorkspaceQueue = 'delete-workspace';

export interface DeleteWorkspaceQueueJobPayload {
  organizationId: string;
  userId: number;
  // Evenbooks: what names the database once the company's row is gone. Jobs
  // that were added before these existed don't have them.
  tenantId?: number;
  databaseName?: string;
}

export interface IWorkspaceSetDefaultEventPayload {
  tenantId: number;
  organizationId: string;
  userId: number;
}
