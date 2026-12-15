import { Inject, Injectable } from '@nestjs/common';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ConfigService } from '@nestjs/config';
import { TenantModelProxy } from '../System/models/TenantBaseModel';
import { DocumentModel } from './models/Document.model';
import { S3_CLIENT } from '../S3/S3.module';
import { attachmentContentDisposition } from '../ob/common/attachmentPolicy';

@Injectable()
export class GetAttachmentPresignedUrl {
  constructor(
    private readonly configService: ConfigService,

    @Inject(DocumentModel.name)
    private readonly documentModel: TenantModelProxy<typeof DocumentModel>,

    @Inject(S3_CLIENT)
    private readonly s3Client: S3Client,
  ) {}

  /**
   * Retrieves the presigned url of the given attachment key with the original filename.
   * @param {string} key -
   * @returns {string}
   */
  async getPresignedUrl(key: string) {
    const foundDocument = await this.documentModel()
      .query()
      .findOne({ key })
      .throwIfNotFound();
    const config = this.configService.get('s3');

    // Evenbooks: header-safe download disposition with the original name.
    const ResponseContentDisposition = attachmentContentDisposition(
      foundDocument?.originName,
      'attachment',
    );
    const command = new GetObjectCommand({
      Bucket: config.bucket,
      Key: key,
      ResponseContentDisposition,
    });
    const signedUrl = await getSignedUrl(this.s3Client, command, {
      expiresIn: 300,
    });

    return signedUrl;
  }
}
