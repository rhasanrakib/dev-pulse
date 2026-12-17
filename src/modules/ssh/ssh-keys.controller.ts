import { Body, Controller, Get, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../admin-auth/guards/admin-auth.guard';
import { CsrfGuard } from '../admin-auth/guards/csrf.guard';
import { SshKeysService } from './ssh-keys.service';
import { errorText, pageLocals, redirectWithSession, setFlash, str } from '../../common/methods/admin-page';
import { Area } from '../../common/decorators/area.decorator';

@Controller('admin/ssh-keys')
@Area('servers')
@UseGuards(AdminAuthGuard, CsrfGuard)
export class SshKeysController {
  constructor(private readonly keys: SshKeysService) {}

  @Get()
  async list(@Req() req: Request, @Res() res: Response) {
    const keys = await this.keys.findAll();
    const usage = Object.fromEntries(
      await Promise.all(keys.map(async (k) => [k._id.toString(), await this.keys.usage(k._id.toString())] as const)),
    );
    return res.render('admin/ssh-keys/index', { ...pageLocals(req, 'SSH keys', 'ssh-keys'), keys, usage });
  }

  @Post()
  async create(@Req() req: Request, @Res() res: Response, @Body() body: any) {
    try {
      const key =
        str(body.mode) === 'import'
          ? await this.keys.import(str(body.name), str(body.privateKey))
          : await this.keys.generate(str(body.name));
      setFlash(req, { success: `SSH key "${key.name}" ${key.origin === 'generated' ? 'generated' : 'imported'}.` });
      const back = str(body.returnTo);
      return redirectWithSession(req, res, back.startsWith('/admin/') ? back : `/admin/ssh-keys/${key._id}`);
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The SSH key could not be saved.') });
      return redirectWithSession(req, res, '/admin/ssh-keys');
    }
  }

  @Get(':id')
  async show(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const key = await this.keys.findById(id);
    if (!key) {
      setFlash(req, { error: 'SSH key not found.' });
      return redirectWithSession(req, res, '/admin/ssh-keys');
    }
    const usage = await this.keys.usage(id);
    return res.render('admin/ssh-keys/show', { ...pageLocals(req, key.name, 'ssh-keys'), key, usage });
  }

  @Post(':id/delete')
  async remove(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    try {
      await this.keys.delete(id);
      setFlash(req, { success: 'SSH key deleted.' });
      return redirectWithSession(req, res, '/admin/ssh-keys');
    } catch (err) {
      setFlash(req, { error: errorText(err, 'The SSH key could not be deleted.') });
      return redirectWithSession(req, res, `/admin/ssh-keys/${id}`);
    }
  }
}
