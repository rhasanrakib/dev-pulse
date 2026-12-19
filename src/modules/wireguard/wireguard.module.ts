import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { ServersModule } from '../servers/servers.module';
import { AuditModule } from '../audit/audit.module';
import { WireguardNetwork, WireguardNetworkSchema } from './schemas/wireguard-network.schema';
import { WireguardHub, WireguardHubSchema } from './schemas/wireguard-hub.schema';
import { WireguardPeer, WireguardPeerSchema } from './schemas/wireguard-peer.schema';
import { WireguardFirewall, WireguardFirewallSchema } from './schemas/wireguard-firewall.schema';
import { WireguardFirewallService } from './wireguard-firewall.service';
import { WireguardService } from './wireguard.service';
import { WireguardOpsService } from './wireguard-ops.service';
import { WireguardController } from './wireguard.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: WireguardNetwork.name, schema: WireguardNetworkSchema },
      { name: WireguardHub.name, schema: WireguardHubSchema },
      { name: WireguardPeer.name, schema: WireguardPeerSchema },
      { name: WireguardFirewall.name, schema: WireguardFirewallSchema },
    ]),
    AdminAuthModule,
    ServersModule,
    AuditModule,
  ],
  controllers: [WireguardController],
  providers: [WireguardService, WireguardOpsService, WireguardFirewallService],
  exports: [WireguardService],
})
export class WireguardModule {}
