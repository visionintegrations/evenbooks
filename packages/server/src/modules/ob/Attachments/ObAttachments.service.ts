import { Readable } from 'node:stream';
import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { S3_CLIENT } from '@/modules/S3/S3.module';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { DocumentModel } from '@/modules/Attachments/models/Document.model';
import { DocumentLinkModel } from '@/modules/Attachments/models/DocumentLink.model';
import { GetAttachment } from '@/modules/Attachments/GetAttachment';
import { DeleteAttachment } from '@/modules/Attachments/DeleteAttachment';
import { getAttachableModelsMap } from '@/modules/Attachments/decorators/InjectAttachable.decorator';
import {
  assertAttachableRef,
  attachmentError,
  AttachableRef,
  CONTACT_REFS,
  contactMatches,
  isAttachableRef,
  isContactRef,
  linkLabel,
  listAttachments,
  OB_ATTACHMENT_ERRORS,
  storageConfigured,
} from './ObAttachments.rules';

/** How long a storage reachability result is reused before the bucket is probed again. */
export const STORAGE_STATUS_TTL_MS = 30_000;
const STORAGE_PROBE_TIMEOUT_MS = 3_000;

type RecordModel = () => {
  query: () => {
    findById: (id: number) => Promise<Record<string, unknown> | undefined>;
    findByIds: (ids: number[]) => Promise<Record<string, unknown>[]>;
  };
};

/**
 * Evenbooks M8 P7: list, link, unlink, download and delete attachments (design/m8-p7-register-attachments.md).
 * Uploads stay on the engine's `POST /api/attachments`.
 */
@Injectable()
export class ObAttachmentsService implements OnModuleInit {
  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly config: ConfigService,
    private readonly getAttachment: GetAttachment,
    private readonly deleteAttachment: DeleteAttachment,

    @Inject(DocumentModel.name)
    private readonly documentModel: TenantModelProxy<typeof DocumentModel>,

    @Inject(DocumentLinkModel.name)
    private readonly linkModel: TenantModelProxy<typeof DocumentLinkModel>,

    @Inject(S3_CLIENT)
    private readonly s3: S3Client,
  ) {}

  private storageProbe?: { at: number; result: Promise<boolean> };

  /** Customers and vendors become attachable for the engine's own link endpoint too. */
  onModuleInit() {
    CONTACT_REFS.forEach((ref) => getAttachableModelsMap().set(ref, true));
  }

  /**
   * Storage counts as configured only when the S3 settings are complete AND the bucket answers a
   * HeadBucket call (settings pointing at an unreachable endpoint would otherwise fail every upload).
   * The result is cached briefly so the screens can ask on every load.
   */
  async status() {
    const s3 = this.config.get('s3');
    if (!storageConfigured(s3)) return { configured: false };
    const now = Date.now();
    if (
      !this.storageProbe ||
      now - this.storageProbe.at > STORAGE_STATUS_TTL_MS
    ) {
      this.storageProbe = { at: now, result: this.bucketReachable(s3.bucket) };
    }
    return { configured: await this.storageProbe.result };
  }

  private async bucketReachable(bucket: string): Promise<boolean> {
    try {
      await this.s3.send(new HeadBucketCommand({ Bucket: bucket }), {
        abortSignal: AbortSignal.timeout(STORAGE_PROBE_TIMEOUT_MS),
      });
      return true;
    } catch {
      return false;
    }
  }

  private recordModel(ref: AttachableRef): RecordModel {
    return this.moduleRef.get(ref, { strict: false }) as RecordModel;
  }

  private async findDocument(key: string) {
    const doc = key
      ? await this.documentModel().query().findOne('key', key)
      : undefined;
    if (!doc) throw attachmentError(OB_ATTACHMENT_ERRORS.ATTACHMENT_NOT_FOUND);
    return doc;
  }

  private async findRecord(ref: AttachableRef, id: number) {
    const record = Number.isInteger(id)
      ? await this.recordModel(ref)().query().findById(id)
      : undefined;
    const ok =
      !!record &&
      (!isContactRef(ref) ||
        contactMatches(ref, record.contactService as string));
    if (!ok)
      throw attachmentError(OB_ATTACHMENT_ERRORS.ATTACHMENT_RECORD_NOT_FOUND, {
        modelRef: ref,
        modelId: id,
      });
    return record;
  }

  /** Every file (or the files of one record) with the records each one is attached to. */
  async list(filter: { modelRef?: string; modelId?: number } = {}) {
    let documents: DocumentModel[];
    let links: DocumentLinkModel[];
    if (filter.modelRef) {
      // A record filter needs both halves; never query with modelId NaN.
      if (filter.modelId == null || !Number.isInteger(Number(filter.modelId)))
        throw attachmentError(
          OB_ATTACHMENT_ERRORS.ATTACHMENT_RECORD_NOT_FOUND,
          {
            modelRef: filter.modelRef,
            modelId: filter.modelId,
          },
        );
      const ref = assertAttachableRef(filter.modelRef);
      const own = await this.linkModel()
        .query()
        .where('modelRef', ref)
        .where('modelId', Number(filter.modelId));
      const ids = [...new Set(own.map((l) => Number(l['documentId'])))];
      documents = ids.length
        ? await this.documentModel().query().whereIn('id', ids)
        : [];
      links = ids.length
        ? await this.linkModel().query().whereIn('documentId', ids)
        : [];
    } else {
      [documents, links] = await Promise.all([
        this.documentModel().query(),
        this.linkModel().query(),
      ]);
    }
    const linkRows = links.map((l) => ({
      documentId: Number(l['documentId']),
      modelRef: String(l['modelRef']),
      modelId: Number(l['modelId']),
    }));
    return {
      data: listAttachments(
        documents.map((d) => ({
          id: Number(d.id),
          key: d.key,
          originName: d.originName,
          size: d.size,
          mimeType: d.mimeType,
          createdAt: d['createdAt'],
        })),
        linkRows,
        await this.labels(linkRows),
      ),
    };
  }

  private async labels(links: { modelRef: string; modelId: number }[]) {
    const byRef = new Map<AttachableRef, Set<number>>();
    links.forEach((l) => {
      if (!isAttachableRef(l.modelRef)) return;
      byRef.set(
        l.modelRef,
        (byRef.get(l.modelRef) ?? new Set()).add(l.modelId),
      );
    });
    const out = new Map<string, string>();
    await Promise.all(
      [...byRef.entries()].map(async ([ref, ids]) => {
        try {
          const records = await this.recordModel(ref)()
            .query()
            .findByIds([...ids]);
          records.forEach((r) =>
            out.set(`${ref}:${r.id as number}`, linkLabel(ref, r)),
          );
        } catch {
          // A model that cannot be read leaves its links unlabelled.
        }
      }),
    );
    return out;
  }

  /**
   * The stored file with its metadata (original name, content type, length). The body is the
   * storage stream, so callers pipe it rather than holding the whole file in memory. The key is
   * looked up in this organization's documents before storage is read.
   */
  async file(key: string) {
    const doc = await this.findDocument(key);
    const obj = await this.getAttachment.getAttachment(key);
    return {
      name: doc.originName,
      contentType:
        doc.mimeType || obj.ContentType || 'application/octet-stream',
      contentLength:
        typeof obj.ContentLength === 'number' ? obj.ContentLength : undefined,
      body: obj.Body as Readable,
    };
  }

  async link(key: string, modelRef: string, modelId: number) {
    const ref = assertAttachableRef(modelRef);
    const doc = await this.findDocument(key);
    await this.findRecord(ref, modelId);
    const existing = await this.linkModel()
      .query()
      .where('modelRef', ref)
      .where('modelId', modelId)
      .where('documentId', doc.id);
    if (existing.length)
      throw attachmentError(OB_ATTACHMENT_ERRORS.ATTACHMENT_ALREADY_LINKED);
    await this.linkModel()
      .query()
      .insert({ modelRef: ref, modelId, documentId: doc.id } as never);
    return { key, modelRef: ref, modelId };
  }

  /** Removes one link; the file stays in the Attachments list. No-op when it was not linked. */
  async unlink(key: string, modelRef: string, modelId: number) {
    const ref = assertAttachableRef(modelRef);
    const doc = await this.findDocument(key);
    const removed = await this.linkModel()
      .query()
      .where('modelRef', ref)
      .where('modelId', modelId)
      .where('documentId', doc.id)
      .delete();
    return { key, modelRef: ref, modelId, unlinked: Number(removed) };
  }

  /** Deletes the stored file and every link to it. */
  async delete(key: string) {
    await this.findDocument(key);
    await this.deleteAttachment.delete(key);
    return { key, deleted: true };
  }
}
