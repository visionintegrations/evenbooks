import { MiddlewareConsumer, Module, RequestMethod } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { APP_GUARD, APP_INTERCEPTOR, APP_PIPE, APP_FILTER } from '@nestjs/core';
import { join } from 'path';
import { ServeStaticModule } from '@nestjs/serve-static';
import { RedisModule } from '@liaoliaots/nestjs-redis';
import {
  AcceptLanguageResolver,
  CookieResolver,
  HeaderResolver,
  I18nModule,
  QueryResolver,
} from 'nestjs-i18n';
import { BullBoardModule } from '@bull-board/nestjs';
import { ExpressAdapter } from '@bull-board/express';
import { createBullBoardAuthMiddleware } from '@/middleware/bull-board-auth.middleware';
import { BullModule } from '@nestjs/bullmq';
import { ScheduleModule } from '@nestjs/schedule';
import { PassportModule } from '@nestjs/passport';
import { ClsModule, ClsService } from 'nestjs-cls';
import { AppController } from './App.controller';
import { AppService } from './App.service';
import { ItemsModule } from '../Items/Items.module';
import { ItemReorderPointsModule } from '../ItemReorderPoints/ItemReorderPoints.module';
import { config } from '../../common/config';
import { ENV_FILE_PATHS } from '../../common/config/env';
import { SystemDatabaseModule } from '../System/SystemDB/SystemDB.module';
import { SystemModelsModule } from '../System/SystemModels/SystemModels.module';
import { TenancyDatabaseModule } from '../Tenancy/TenancyDB/TenancyDB.module';
import { TenancyModelsModule } from '../Tenancy/TenancyModels/Tenancy.module';
import { LoggerMiddleware } from '@/middleware/logger.middleware';
import { ExcludeNullInterceptor } from '@/interceptors/ExcludeNull.interceptor';
import { UserIpInterceptor } from '@/interceptors/user-ip.interceptor';
import { TransformerModule } from '../Transformer/Transformer.module';
import { AccountsModule } from '../Accounts/Accounts.module';
import { ExpensesModule } from '../Expenses/Expenses.module';
import { ItemCategoryModule } from '../ItemCategories/ItemCategory.module';
import { TaxRatesModule } from '../TaxRates/TaxRate.module';
import { PdfTemplatesModule } from '../PdfTemplate/PdfTemplates.module';
import { BranchesModule } from '../Branches/Branches.module';
import { TrackingCategoriesModule } from '../TrackingCategories/TrackingCategories.module';
import { WarehousesModule } from '../Warehouses/Warehouses.module';
import { SerializeInterceptor } from '@/common/interceptors/serialize.interceptor';
import { ToJsonInterceptor } from '@/common/interceptors/to-json.interceptor';
import { ValidationPipe } from '@/common/pipes/ClassValidation.pipe';
import { ServiceErrorFilter } from '@/common/filters/service-error.filter';
import { ModelHasRelationsFilter } from '@/common/filters/model-has-relations.filter';
import { ChromiumlyTenancyModule } from '../ChromiumlyTenancy/ChromiumlyTenancy.module';
import { CustomersModule } from '../Customers/Customers.module';
import { VendorsModule } from '../Vendors/Vendors.module';
import { SaleEstimatesModule } from '../SaleEstimates/SaleEstimates.module';
import { BillsModule } from '../Bills/Bills.module';
import { SaleInvoicesModule } from '../SaleInvoices/SaleInvoices.module';
import { RecurringInvoicesModule } from '../RecurringInvoices/RecurringInvoices.module';
import { SaleReceiptsModule } from '../SaleReceipts/SaleReceipts.module';
import { ManualJournalsModule } from '../ManualJournals/ManualJournals.module';
import { BudgetsModule } from '../Budgets/Budgets.module';
import { CreditNotesModule } from '../CreditNotes/CreditNotes.module';
import { VendorCreditsModule } from '../VendorCredit/VendorCredits.module';
import { VendorCreditApplyBillsModule } from '../VendorCreditsApplyBills/VendorCreditApplyBills.module';
import { VendorCreditsRefundModule } from '../VendorCreditsRefund/VendorCreditsRefund.module';
import { CreditNoteRefundsModule } from '../CreditNoteRefunds/CreditNoteRefunds.module';
import { BillPaymentsModule } from '../BillPayments/BillPayments.module';
import { PaymentsReceivedModule } from '../PaymentReceived/PaymentsReceived.module';
import { LedgerModule } from '../Ledger/Ledger.module';
import { BankRulesModule } from '../BankRules/BankRules.module';
import { BankAccountsModule } from '../BankingAccounts/BankAccounts.module';
import { BankingTransactionsExcludeModule } from '../BankingTransactionsExclude/BankingTransactionsExclude.module';
import { BankingTransactionsRegonizeModule } from '../BankingTranasctionsRegonize/BankingTransactionsRegonize.module';
import { BankingMatchingModule } from '../BankingMatching/BankingMatching.module';
import { BankingTransactionsModule } from '../BankingTransactions/BankingTransactions.module';
import { BankingReconciliationModule } from '../BankingReconciliation/BankingReconciliation.module';
import { TransactionsLockingModule } from '../TransactionsLocking/TransactionsLocking.module';
import { SettingsModule } from '../Settings/Settings.module';
import { InventoryAdjustmentsModule } from '../InventoryAdjutments/InventoryAdjustments.module';
import { PostHogModule } from '../EventsTracker/postHog.module';
import { EventTrackerModule } from '../EventsTracker/EventTracker.module';
import { MailModule } from '../Mail/Mail.module';
import { FinancialStatementsModule } from '../FinancialStatements/FinancialStatements.module';
import { StripePaymentModule } from '../StripePayment/StripePayment.module';
import { FeaturesModule } from '../Features/Features.module';
import { InventoryCostModule } from '../InventoryCost/InventoryCost.module';
import { WarehousesTransfersModule } from '../WarehousesTransfers/WarehouseTransfers.module';
import { DashboardModule } from '../Dashboard/Dashboard.module';
import { PaymentLinksModule } from '../PaymentLinks/PaymentLinks.module';
import { RolesModule } from '../Roles/Roles.module';
import { SubscriptionModule } from '../Subscription/Subscription.module';
import { OrganizationModule } from '../Organization/Organization.module';
import { WorkspacesModule } from '../EE/Workspaces/Workspaces.module';
import { TenantDBManagerModule } from '../TenantDBManager/TenantDBManager.module';
import { PaymentServicesModule } from '../PaymentServices/PaymentServices.module';
import { AuthModule } from '../Auth/Auth.module';
import { TenancyModule } from '../Tenancy/Tenancy.module';
import { LoopsModule } from '../Loops/Loops.module';
import { AttachmentsModule } from '../Attachments/Attachment.module';
import { S3Module } from '../S3/S3.module';
import { ExportModule } from '../Export/Export.module';
import { ImportModule } from '../Import/Import.module';
import { CreditNotesApplyInvoiceModule } from '../CreditNotesApplyInvoice/CreditNotesApplyInvoice.module';
import { ResourceModule } from '../Resource/Resource.module';
import { ViewsModule } from '../Views/Views.module';
import { CurrenciesModule } from '../Currencies/Currencies.module';
import { MiscellaneousModule } from '../Miscellaneous/Miscellaneous.module';
import { UsersModule } from '../UsersModule/Users.module';
import { ContactsModule } from '../Contacts/Contacts.module';
import { BankingPlaidModule } from '../BankingPlaid/BankingPlaid.module';
import { BankingCategorizeModule } from '../BankingCategorize/BankingCategorize.module';
import { ExchangeRatesModule } from '../ExchangeRates/ExchangeRates.module';
import { WebhooksModule } from '../Webhooks/Webhooks.module';
import { ObCustomersModule } from '../ob/Customers/ObCustomers.module';
import { ObDimensionsModule } from '../ob/Dimensions/Dimensions.module';
// Evenbooks (A1): void and closing date.
import { ObVoidModule } from '../ob/Void/Void.module';
import { ObBooksClosingModule } from '../ob/BooksClosing/BooksClosing.module';
import { ObBadDebtModule } from '../ob/BadDebt/BadDebt.module';
// Evenbooks (B4): fiscal year and year-end close.
import { ObYearEndModule } from '../ob/YearEnd/YearEnd.module';
import { TenantModelsInitializeModule } from '../Tenancy/TenantModelsInitialize.module';
import { SocketModule } from '../Socket/Socket.module';
import { NotificationsModule } from '../Notifications/Notifications.module';
import { EEModule } from '../EE/EE.module';
import { AnalyticsModule } from '../Analytics/Analytics.module';
import { AiAssistantModule } from '../AiAssistant/AiAssistant.module';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AppThrottleModule } from './AppThrottle.module';
import { IdempotencyInterceptor } from '../Idempotency/Idempotency.interceptor';
import { IdempotencyService } from '../Idempotency/Idempotency.service';
import { IdempotencyRetentionModule } from '../Idempotency/IdempotencyRetention.module';
import { AccountDetailTypesModule } from '../ob/AccountDetailTypes/AccountDetailTypes.module';
import { ObBankDepositsModule } from '../ob/BankDeposits/BankDeposits.module';
import { ObCustomerDepositsModule } from '../ob/CustomerDeposits/CustomerDeposits.module';
import { ObSearchModule } from '../ob/Search/ObSearch.module';
import { ObIntegrationsModule } from '../ob/Integrations/Integrations.module';
import { ObDelayedTransactionsModule } from '../ob/DelayedTransactions/DelayedTransactions.module';
import { ObStatementsModule } from '../ob/Statements/Statements.module';
import { ObBankFeedModule } from '../ob/BankFeed/BankFeed.module';
import { ObEstimatesModule } from '../ob/Estimates/Estimates.module';
import { ObMigrationModule } from '../ob/Migration/Migration.module';
import { ObSalesTaxModule } from '../ob/SalesTax/SalesTax.module';
import { ObRefundReceiptsModule } from '../ob/RefundReceipts/RefundReceipts.module';
import { ObCreditApplicationsModule } from '../ob/CreditApplications/CreditApplications.module';
import { ObRecurringTransactionsModule } from '../ob/RecurringTransactions/RecurringTransactions.module';
import { ObTieOutModule } from '../ob/TieOut/TieOut.module';
import { ObReportsModule } from '../ob/Reports/ObReports.module';
import { ObPaymentsModule } from '../ob/Payments/Payments.module';
import { ObWorkerShutdownModule } from '../ob/WorkerShutdown/WorkerShutdown.module';
import { ObPortalModule } from '../ob/Portal/Portal.module';
import { ObVendor1099Module } from '../ob/Vendor1099/Vendor1099.module';
import { ObProjectsModule } from '../ob/Projects/Projects.module';
import { ObTimeModule } from '../ob/Time/Time.module';
import { ObCustomFieldsModule } from '../ob/CustomFields/CustomFields.module';
import { ObBudgetsModule } from '../ob/Budgets/ObBudgets.module';
import { ObMileageModule } from '../ob/Mileage/Mileage.module';
import { ObReportSchedulesModule } from '../ob/ReportSchedules/ReportSchedules.module';
import { ObSecurityModule } from '../ob/Security/Security.module';
import { ObFeedbackModule } from '../ob/Feedback/Feedback.module';
import { ObMembersModule } from '../ob/Members/Members.module';
import { ObPurchaseOrdersModule } from '../ob/PurchaseOrders/PurchaseOrders.module';
import { ObBillApprovalsModule } from '../ob/BillApprovals/BillApprovals.module';
import { ObSalesMailModule } from '../ob/SalesMail/SalesMail.module';
import { ObCreditCardCreditsModule } from '../ob/CreditCardCredits/CreditCardCredits.module';
import { ObTransfersModule } from '../ob/Transfers/Transfers.module';
import { ObAttachmentsModule } from '../ob/Attachments/ObAttachments.module';
import { ObPrimaryDimensionsModule } from '../ob/PrimaryDimensions/PrimaryDimensions.module';
import { ObInventoryAdjustmentsModule } from '../ob/InventoryAdjustments/ObInventoryAdjustments.module';
import { ObFormStylesModule } from '../ob/FormStyles/FormStyles.module';
import { ObFxModule } from '../ob/Fx/Fx.module';
import { ObCompaniesModule } from '../ob/Companies/Companies.module';
import { ObHeldWebhooksModule } from '../ob/HeldWebhooks/HeldWebhooks.module';
import { ObSystemAdminModule } from '../ob/SystemAdmin/SystemAdmin.module';
import { ObSystemPeopleModule } from '../ob/SystemPeople/SystemPeople.module';

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: join(__dirname, '../../..', 'public'),
      serveRoot: '/public',
    }),

    ConfigModule.forRoot({
      envFilePath: ENV_FILE_PATHS,
      load: config,
      isGlobal: true,
    }),
    SystemDatabaseModule,
    SystemModelsModule,
    EventEmitterModule.forRoot(),
    I18nModule.forRootAsync({
      useFactory: () => ({
        fallbackLanguage: 'en',
        loaderOptions: {
          path: join(__dirname, '../../i18n/'),
          watch: true,
        },
      }),
      resolvers: [
        new QueryResolver(),
        new HeaderResolver(),
        new CookieResolver(),
        AcceptLanguageResolver,
      ],
    }),
    PassportModule,
    AppThrottleModule,
    BullModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: async (configService: ConfigService) => ({
        connection: {
          host: configService.get('queue.host'),
          port: configService.get('queue.port'),
        },
      }),
      inject: [ConfigService],
    }),
    BullBoardModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => {
        const enabled = configService.get<boolean>('bullBoard.enabled');
        const username = configService.get<string>('bullBoard.username');
        const password = configService.get<string>('bullBoard.password');
        return {
          route: '/queues',
          adapter: ExpressAdapter,
          middleware: createBullBoardAuthMiddleware(
            enabled,
            username,
            password,
          ),
        };
      },
      inject: [ConfigService],
    }),
    ClsModule.forRoot({
      global: true,
      middleware: {
        setup: (cls: ClsService, req: Request, _res: Response) => {
          cls.set('organizationId', req.headers['organization-id']);
        },
        mount: true,
        generateId: true,
        saveReq: true,
      },
    }),
    RedisModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        config: {
          host: configService.get('redis.host'),
          port: configService.get('redis.port'),
        },
      }),
      inject: [ConfigService],
    }),
    ScheduleModule.forRoot(),
    IdempotencyRetentionModule,
    TenancyDatabaseModule,
    TenancyModelsModule,
    TenantModelsInitializeModule,
    AuthModule,
    TenancyModule,
    ChromiumlyTenancyModule,
    TransformerModule,
    MailModule,
    ItemsModule,
    ItemReorderPointsModule,
    ItemCategoryModule,
    AccountsModule,
    ExpensesModule,
    TaxRatesModule,
    PdfTemplatesModule,
    BranchesModule,
    TrackingCategoriesModule,
    WarehousesModule,
    WarehousesTransfersModule,
    CustomersModule,
    VendorsModule,
    SaleInvoicesModule,
    RecurringInvoicesModule,
    SaleEstimatesModule,
    SaleReceiptsModule,
    BillsModule,
    ManualJournalsModule,
    BudgetsModule,
    CreditNotesModule,
    VendorCreditsModule,
    VendorCreditApplyBillsModule,
    VendorCreditsRefundModule,
    CreditNoteRefundsModule,
    CreditNotesApplyInvoiceModule,
    BillPaymentsModule,
    PaymentsReceivedModule,
    LedgerModule,
    BankAccountsModule,
    BankRulesModule,
    BankingTransactionsExcludeModule,
    BankingTransactionsRegonizeModule,
    BankingTransactionsModule,
    BankingMatchingModule,
    BankingReconciliationModule,
    BankingPlaidModule,
    BankingCategorizeModule,
    TransactionsLockingModule,
    SettingsModule,
    FeaturesModule,
    InventoryAdjustmentsModule,
    InventoryCostModule,
    PostHogModule,
    EventTrackerModule,
    FinancialStatementsModule,
    StripePaymentModule,
    DashboardModule,
    PaymentLinksModule,
    RolesModule,
    SubscriptionModule,
    OrganizationModule,
    WorkspacesModule,
    TenantDBManagerModule,
    PaymentServicesModule,
    LoopsModule,
    AttachmentsModule,
    S3Module,
    ExportModule,
    ImportModule,
    ResourceModule,
    ViewsModule,
    CurrenciesModule,
    MiscellaneousModule,
    UsersModule,
    ContactsModule,
    SocketModule,
    NotificationsModule,
    EEModule,
    AnalyticsModule,
    AiAssistantModule,
    ExchangeRatesModule,
    WebhooksModule,
    AccountDetailTypesModule,
    ObCustomersModule,
    ObBankDepositsModule,
    ObCustomerDepositsModule,
    ObDimensionsModule,
    ObSearchModule,
    ObIntegrationsModule,
    ObBooksClosingModule,
    ObVoidModule,
    ObBadDebtModule,
    ObDelayedTransactionsModule,
    ObStatementsModule,
    ObBankFeedModule,
    ObEstimatesModule,
    ObMigrationModule,
    ObTieOutModule,
    ObYearEndModule,
    ObSalesTaxModule,
    ObRecurringTransactionsModule,
    ObReportsModule,
    ObPaymentsModule,
    ObWorkerShutdownModule,
    ObSecurityModule,
    ObFeedbackModule,
    ObMembersModule,
    ObPortalModule,
    ObVendor1099Module,
    ObProjectsModule,
    ObTimeModule,
    ObCustomFieldsModule,
    ObBudgetsModule,
    ObMileageModule,
    ObReportSchedulesModule,
    ObPurchaseOrdersModule,
    ObBillApprovalsModule,
    ObSalesMailModule,
    ObCreditCardCreditsModule,
    ObTransfersModule,
    ObRefundReceiptsModule,
    ObCreditApplicationsModule,
    ObAttachmentsModule,
    ObPrimaryDimensionsModule,
    ObInventoryAdjustmentsModule,
    ObFormStylesModule,
    ObFxModule,
    ObCompaniesModule,
    ObSystemAdminModule,
    ObSystemPeopleModule,
    ObHeldWebhooksModule,
  ],
  controllers: [AppController],
  providers: [
    {
      provide: APP_PIPE,
      useClass: ValidationPipe,
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: IdempotencyInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: SerializeInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ToJsonInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: UserIpInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ExcludeNullInterceptor,
    },
    {
      provide: APP_FILTER,
      useClass: ServiceErrorFilter,
    },
    {
      provide: APP_FILTER,
      useClass: ModelHasRelationsFilter,
    },
    IdempotencyService,
    AppService,
  ],
})
export class AppModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(LoggerMiddleware)
      .forRoutes({ path: '*', method: RequestMethod.ALL });
  }
}
