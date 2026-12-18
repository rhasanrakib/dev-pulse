import { Body, Controller, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { isIP } from 'node:net';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { ServersService } from '../servers/servers.service';
import { DnsService } from './dns.service';
import { checked, errorText, pageLocals, redirectWithSession, session, setFlash, str } from '../../common/methods/admin-page';
import { isEditableType, shortName, ttlLabel } from '../../common/methods/dns-record';
import { DNS_RECORD_TYPES, PROXIABLE_TYPES, TTL_CHOICES } from '../../common/constants/dns-record.constants';
import type { DnsRecordInput } from '../../common/interfaces/dns-record.interface';
import { Area } from '../../common/decorators/area.decorator';

function recordInput(body: any): DnsRecordInput {
  return {
    type: str(body.type),
    name: str(body.name),
    content: str(body.content),
    ttl: str(body.ttl),
    proxied: checked(body.proxied),
    priority: str(body.priority),
    comment: str(body.comment),
  };
}

function adminName(req: Request): string {
  return (session(req)?.adminUser?.name || session(req)?.adminUser?.email || 'admin');
}

@Controller('dns')
@Area('network')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class DnsController {
  constructor(
    private readonly dns: DnsService,
    private readonly servers: ServersService,
  ) {}

  /** Server addresses offered while typing a record's content. */
  private async serverAddresses() {
    return (await this.servers.findAll())
      .filter((s) => isIP(s.host))
      .map((s) => ({ name: s.name, ip: s.host, v6: isIP(s.host) === 6 }));
  }

  private zoneUrl(tokenId: string, zoneId: string) {
    return `/dns/${encodeURIComponent(tokenId)}/zones/${encodeURIComponent(zoneId)}`;
  }

  @Get()
  async index(@Req() req: Request, @Res() res: Response) {
    const s = session(req);
    const draftName = s?.dnsTokenDraft ?? '';
    if (s?.dnsTokenDraft !== undefined) delete s.dnsTokenDraft;
    return res.render('admin/dns/index', {
      ...pageLocals(req, 'DNS', 'dns'),
      groups: await this.dns.tokensWithZones(),
      draftName,
    });
  }

  @Post('tokens')
  async addToken(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      const { token, zones } = await this.dns.addToken(str(body.name), str(body.token));
      setFlash(req, {
        success: zones
          ? `Token "${token.name}" added. It can manage ${zones} ${zones === 1 ? 'zone' : 'zones'}.`
          : `Token "${token.name}" added, but it sees no zones. Give it access to your zones in Cloudflare.`,
      });
    } catch (err) {
      // The token itself is never kept in the session
      session(req).dnsTokenDraft = str(body.name);
      setFlash(req, { error: errorText(err, 'The token could not be added.') });
    }
    return redirectWithSession(req, res, '/dns');
  }

  @Post('tokens/:id/check')
  async check(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      const r = await this.dns.check(id);
      setFlash(req, r.error ? { error: `${r.token.name}: ${r.error}` } : { success: `${r.token.name} works: ${r.zones.length} ${r.zones.length === 1 ? 'zone' : 'zones'}.` });
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The token could not be checked.') });
    }
    return redirectWithSession(req, res, '/dns');
  }

  @Post('tokens/:id/delete')
  async removeToken(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      const token = await this.dns.removeToken(id);
      setFlash(req, { success: `Token "${token.name}" removed from Dev Pulse. Delete it in Cloudflare too if nothing else uses it.` });
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The token could not be removed.') });
    }
    return redirectWithSession(req, res, '/dns');
  }

  @Get(':tokenId/zones/:zoneId')
  async zone(
    @Param('tokenId') tokenId: string,
    @Param('zoneId') zoneId: string,
    @Req() req: Request,
    @Res() res: Response,
    @Query('q') qRaw?: string,
    @Query('type') typeRaw?: string,
  ) {
    let data: Awaited<ReturnType<DnsService['zone']>>;
    try {
      data = await this.dns.zone(tokenId, zoneId);
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The zone could not be read.') });
      return redirectWithSession(req, res, '/dns');
    }
    const s = session(req);
    const draft = s?.dnsRecordDraft?.zoneId === zoneId ? s.dnsRecordDraft.input : null;
    if (s?.dnsRecordDraft) delete s.dnsRecordDraft;

    const q = (typeof qRaw === 'string' ? qRaw : '').trim().toLowerCase().slice(0, 100);
    const types = [...new Set(data.records.map((r) => r.type))].sort();
    const type = types.includes(typeof typeRaw === 'string' ? typeRaw : '') ? typeRaw! : '';
    const records = data.records
      .filter((r) => !type || r.type === type)
      .filter((r) => !q || r.name.toLowerCase().includes(q) || r.content.toLowerCase().includes(q) || (r.comment ?? '').toLowerCase().includes(q))
      .map((r) => ({ ...r, short: shortName(r.name, data.zone.name), ttlText: ttlLabel(r.ttl), editable: isEditableType(r.type) }));

    return res.render('admin/dns/zone', {
      ...pageLocals(req, data.zone.name, 'dns'),
      token: data.token,
      zone: data.zone,
      records,
      total: data.records.length,
      types,
      filter: { q, type },
      draft: draft ?? { type: 'A', name: '', content: '', ttl: '1', proxied: true, priority: '', comment: '' },
      recordTypes: DNS_RECORD_TYPES,
      proxiable: PROXIABLE_TYPES,
      ttlChoices: TTL_CHOICES,
      addresses: await this.serverAddresses(),
      zoneUrl: this.zoneUrl(tokenId, zoneId),
    });
  }

  @Post(':tokenId/zones/:zoneId/records')
  async create(@Param('tokenId') tokenId: string, @Param('zoneId') zoneId: string, @Req() req: Request, @Res() res: Response, @Body() body: any) {
    const input = recordInput(body);
    try {
      const r = await this.dns.createRecord(tokenId, zoneId, input, adminName(req));
      setFlash(req, { success: `Added ${r.type} ${r.name}.` });
    } catch (err) {
      session(req).dnsRecordDraft = { zoneId, input };
      setFlash(req, { error: errorText(err, 'The record could not be added.') });
    }
    return redirectWithSession(req, res, this.zoneUrl(tokenId, zoneId));
  }

  @Get(':tokenId/zones/:zoneId/records/:recordId')
  async editForm(
    @Param('tokenId') tokenId: string,
    @Param('zoneId') zoneId: string,
    @Param('recordId') recordId: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    let data: Awaited<ReturnType<DnsService['record']>>;
    try {
      data = await this.dns.record(tokenId, zoneId, recordId);
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The record could not be read.') });
      return redirectWithSession(req, res, this.zoneUrl(tokenId, zoneId));
    }
    const { zone, record } = data;
    if (!isEditableType(record.type)) {
      setFlash(req, { warning: `${record.type} records can only be edited in Cloudflare.` });
      return redirectWithSession(req, res, this.zoneUrl(tokenId, zoneId));
    }
    const s = session(req);
    const draft = s?.dnsRecordDraft?.recordId === recordId ? s.dnsRecordDraft.input : null;
    if (s?.dnsRecordDraft) delete s.dnsRecordDraft;
    return res.render('admin/dns/record', {
      ...pageLocals(req, `${record.type} ${record.name}`, 'dns'),
      token: data.token,
      zone,
      record,
      draft: draft ?? {
        type: record.type,
        name: shortName(record.name, zone.name),
        content: record.content,
        ttl: String(record.ttl),
        proxied: !!record.proxied,
        priority: record.priority === undefined ? '' : String(record.priority),
        comment: record.comment ?? '',
      },
      recordTypes: DNS_RECORD_TYPES,
      proxiable: PROXIABLE_TYPES,
      ttlChoices: TTL_CHOICES,
      addresses: await this.serverAddresses(),
      zoneUrl: this.zoneUrl(tokenId, zoneId),
    });
  }

  @Post(':tokenId/zones/:zoneId/records/:recordId')
  async update(
    @Param('tokenId') tokenId: string,
    @Param('zoneId') zoneId: string,
    @Param('recordId') recordId: string,
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: any,
  ) {
    const input = recordInput(body);
    try {
      const r = await this.dns.updateRecord(tokenId, zoneId, recordId, input, adminName(req));
      setFlash(req, { success: `Saved ${r.type} ${r.name}.` });
      return redirectWithSession(req, res, this.zoneUrl(tokenId, zoneId));
    } catch (err) {
      session(req).dnsRecordDraft = { recordId, input };
      setFlash(req, { error: errorText(err, 'The record could not be saved.') });
      return redirectWithSession(req, res, `${this.zoneUrl(tokenId, zoneId)}/records/${encodeURIComponent(recordId)}`);
    }
  }

  @Post(':tokenId/zones/:zoneId/records/:recordId/delete')
  async remove(
    @Param('tokenId') tokenId: string,
    @Param('zoneId') zoneId: string,
    @Param('recordId') recordId: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    try {
      const r = await this.dns.deleteRecord(tokenId, zoneId, recordId, adminName(req));
      setFlash(req, { success: `Deleted ${r.type} ${r.name}.` });
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The record could not be deleted.') });
    }
    return redirectWithSession(req, res, this.zoneUrl(tokenId, zoneId));
  }
}
