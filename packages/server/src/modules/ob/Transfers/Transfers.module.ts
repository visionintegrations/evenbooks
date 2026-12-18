import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { BankingTransactionsModule } from '@/modules/BankingTransactions/BankingTransactions.module';
import { TransfersService } from './Transfers.service';
import { ObTransfersController } from './Transfers.controller';
import { ObFxModule } from '../Fx/Fx.module';

/** Evenbooks M8 P2: guarded transfers. See docs/evenbooks/design/m8-p2-money-movement.md. */
@Module({
  imports: [TenancyModule, BankingTransactionsModule, ObFxModule],
  controllers: [ObTransfersController],
  providers: [TransfersService],
})
export class ObTransfersModule {}
