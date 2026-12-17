import { Module } from '@nestjs/common';
import { ServersModule } from '../servers/servers.module';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { TerminalController } from './terminal.controller';
import { TerminalGateway } from './terminal.gateway';
import { TerminalTicketsService } from './terminal-tickets.service';

@Module({
  imports: [ServersModule, AdminAuthModule],
  controllers: [TerminalController],
  providers: [TerminalGateway, TerminalTicketsService],
})
export class TerminalModule {}
