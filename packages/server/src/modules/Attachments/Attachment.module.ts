import { Module } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as multerS3 from 'multer-s3';
import { ClsService } from 'nestjs-cls';
import { S3_CLIENT, S3Module } from '../S3/S3.module';
import { DeleteAttachment } from './DeleteAttachment';
import { GetAttachment } from './GetAttachment';
import { GetAttachmentPresignedUrl } from './GetAttachmentPresignedUrl';
import { LinkAttachment } from './LinkAttachment';
import { UnlinkAttachment } from './UnlinkAttachment';
import { ValidateAttachments } from './ValidateAttachments';
import { AttachmentsOnBillPayments } from './events/AttachmentsOnPaymentsMade';
import { AttachmentsOnBills } from './events/AttachmentsOnBills';
import { AttachmentsOnCreditNote } from './events/AttachmentsOnCreditNote';
import { AttachmentsOnExpenses } from './events/AttachmentsOnExpenses';
import { AttachmentsOnPaymentsReceived } from './events/AttachmentsOnPaymentsReceived';
import { AttachmentsOnManualJournals } from './events/AttachmentsOnManualJournals';
import { AttachmentsOnVendorCredits } from './events/AttachmentsOnVendorCredits';
import { AttachmentsOnSaleInvoiceCreated } from './events/AttachmentsOnSaleInvoice';
import { AttachmentsOnSaleReceipt } from './events/AttachmentsOnSaleReceipts';
import { AttachmentsOnSaleEstimates } from './events/AttachmentsOnSaleEstimates';
import { AttachmentsController } from './Attachments.controller';
import { RegisterTenancyModel } from '../Tenancy/TenancyModels/Tenancy.module';
import { DocumentModel } from './models/Document.model';
import { DocumentLinkModel } from './models/DocumentLink.model';
import { AttachmentsApplication } from './AttachmentsApplication';
import { UploadDocument } from './UploadDocument';
import { AttachmentUploadPipeline } from './S3UploadPipeline';
import { MULTER_MODULE_OPTIONS } from '@/common/constants/files.constants';
import { ConfigService } from '@nestjs/config';
import { S3Client } from '@aws-sdk/client-s3';
import {
  ATTACHMENT_MULTER_LIMITS,
  attachmentFileFilter,
  storedAttachmentContentType,
} from '../ob/common/attachmentPolicy';

const models = [
  RegisterTenancyModel(DocumentModel),
  RegisterTenancyModel(DocumentLinkModel),
];

@Module({
  imports: [S3Module, ...models],
  exports: [...models, GetAttachmentPresignedUrl],
  controllers: [AttachmentsController],
  providers: [
    DeleteAttachment,
    GetAttachment,
    GetAttachmentPresignedUrl,
    LinkAttachment,
    UnlinkAttachment,
    ValidateAttachments,
    AttachmentsOnBillPayments,
    AttachmentsOnBills,
    AttachmentsOnCreditNote,
    AttachmentsOnExpenses,
    AttachmentsOnPaymentsReceived,
    AttachmentsOnManualJournals,
    AttachmentsOnVendorCredits,
    AttachmentsOnSaleInvoiceCreated,
    AttachmentsOnSaleReceipt,
    AttachmentsOnSaleEstimates,
    AttachmentsApplication,
    UploadDocument,
    AttachmentUploadPipeline,
    {
      provide: MULTER_MODULE_OPTIONS,
      inject: [ConfigService, S3_CLIENT, ClsService],
      useFactory: (
        configService: ConfigService,
        s3: S3Client,
        cls: ClsService,
      ) => ({
        storage: multerS3({
          s3,
          bucket: configService.get('s3.bucket'),
          // Evenbooks: store the allow-listed type for the file's extension (checked by
          // the file filter) rather than a type guessed from the bytes.
          contentType: function (req, file, cb) {
            cb(
              null,
              storedAttachmentContentType(file.originalname, file.mimetype),
            );
          },
          metadata: function (req, file, cb) {
            cb(null, { fieldName: file.fieldname });
          },
          key: function (req, file, cb) {
            const organizationId = cls.get<string>('organizationId');
            if (!organizationId) {
              return cb(
                new Error('Tenant context required for upload.'),
                undefined as any,
              );
            }
            cb(null, `${organizationId}/${randomUUID()}`);
          },
          // Evenbooks: objects are private; reads go through the API or a signed URL.
          acl: 'private',
        }),
        // Evenbooks: 20 MB cap and a business-document type allowlist.
        limits: ATTACHMENT_MULTER_LIMITS,
        fileFilter: attachmentFileFilter,
        // Browsers send UTF-8 file names; busboy's default is latin1.
        defParamCharset: 'utf8',
      }),
    },
  ],
})
export class AttachmentsModule {}
