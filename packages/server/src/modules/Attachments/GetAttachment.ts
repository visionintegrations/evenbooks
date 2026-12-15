import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3_CLIENT } from '../S3/S3.module';
import { TenantModelProxy } from '../System/models/TenantBaseModel';
import { DocumentModel } from './models/Document.model';
import { isMissingStorageObject } from '../ob/common/attachmentPolicy';

@Injectable()
export class GetAttachment {
  constructor(
    private readonly configService: ConfigService,

    @Inject(S3_CLIENT)
    private readonly s3: S3Client,

    @Inject(DocumentModel.name)
    private readonly documentModel: TenantModelProxy<typeof DocumentModel>,
  ) {}

  /**
   * Retrieves data of the given document key.
   * @param {string} filekey
   */
  async getAttachment(filekey: string) {
    const document = await this.documentModel()
      .query()
      .findOne('key', filekey)
      .throwIfNotFound();

    const params = {
      Bucket: this.configService.get('s3.bucket'),
      Key: filekey,
    };
    // Evenbooks: a row whose stored object is gone answers 404, not 500.
    const data = await this.s3
      .send(new GetObjectCommand(params))
      .catch((error: unknown) => {
        if (isMissingStorageObject(error)) {
          throw new NotFoundException('The attachment file was not found.');
        }
        throw error;
      });

    // Evenbooks: the original file name, for the download disposition.
    return Object.assign(data, { originName: document.originName as string });
  }
}
