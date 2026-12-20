import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import type { Connection } from 'mongoose';
import { utils } from 'ssh2';
import { AppConfigService } from '../config/app-config.service';
import { decryptSecret, encryptSecret } from '../../common/methods/crypto.util';
import { fingerprintOf } from './ssh.service';
import { SshKey, SshKeyDocument } from './schemas/ssh-key.schema';
import type { SshKeyUsage } from './interfaces/ssh-key-usage.interface';

const MAX_KEY_TEXT = 16 * 1024;

@Injectable()
export class SshKeysService {
  constructor(
    @InjectModel(SshKey.name) private readonly model: Model<SshKeyDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly config: AppConfigService,
  ) {}

  findAll() {
    return this.model.find().sort({ name: 1 }).lean().exec();
  }

  async findById(id: string) {
    if (!isValidObjectId(id)) return null;
    return this.model.findById(id).lean().exec();
  }

  async getById(id: string) {
    const key = await this.findById(id);
    if (!key) throw new NotFoundException('SSH key not found');
    return key;
  }

  /** A new ed25519 key pair; only the public half is ever shown. */
  async generate(name: string) {
    const label = this.validName(name);
    const pair = utils.generateKeyPairSync('ed25519', { comment: `devpulse:${label}` });
    return this.store(label, pair.private, 'generated');
  }

  /** An existing unencrypted private key (OpenSSH or PEM). */
  async import(name: string, privateKeyText: string) {
    const label = this.validName(name);
    const text = (privateKeyText || '').trim().replace(/\r\n/g, '\n') + '\n';
    if (text.length > MAX_KEY_TEXT) throw new BadRequestException('That is not an SSH private key');
    const parsed = utils.parseKey(text);
    if (parsed instanceof Error) {
      throw new BadRequestException(
        /encrypted|passphrase/i.test(parsed.message)
          ? 'The key has a passphrase. Remove it first (ssh-keygen -p -N "" -f <file>) or generate a key here.'
          : 'That is not a valid SSH private key',
      );
    }
    const key = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!key?.isPrivateKey()) throw new BadRequestException('Paste the private key, not the public key');
    return this.store(label, text, 'imported');
  }

  /**
   * Imports a pasted private key, or returns the stored key with the same
   * fingerprint, so pasting one key for several Servers keeps one copy.
   */
  async importOrReuse(name: string, privateKeyText: string) {
    const text = (privateKeyText || '').trim();
    if (!text) throw new BadRequestException('Paste the private key (the whole file, including the BEGIN and END lines)');
    const parsed = utils.parseKey(text.replace(/\r\n/g, '\n') + '\n');
    if (!(parsed instanceof Error)) {
      const key = Array.isArray(parsed) ? parsed[0] : parsed;
      if (key?.isPrivateKey()) {
        const existing = await this.model.findOne({ fingerprint: fingerprintOf(key.getPublicSSH()) }).lean().exec();
        if (existing) return { key: existing, created: false };
      }
    }
    return { key: await this.import(await this.freeName(name), text), created: true };
  }

  /** `base`, or `base 2`, `base 3`… whichever no key uses yet. */
  async freeName(base: string) {
    const root = (base || '').trim().slice(0, 56) || 'SSH key';
    for (let i = 1; i < 50; i++) {
      const name = i === 1 ? root : `${root} ${i}`;
      if (!(await this.model.exists({ name }))) return name;
    }
    return `${root} ${Date.now().toString(36)}`;
  }

  private async store(name: string, privateKey: string, origin: 'generated' | 'imported') {
    const parsed = utils.parseKey(privateKey);
    if (parsed instanceof Error) throw new BadRequestException('That is not a valid SSH private key');
    const key = Array.isArray(parsed) ? parsed[0] : parsed;
    const blob = key.getPublicSSH();
    try {
      return await this.model.create({
        name,
        algorithm: key.type,
        publicKey: `${key.type} ${blob.toString('base64')} devpulse:${name}`,
        fingerprint: fingerprintOf(blob),
        privateKeyEncrypted: encryptSecret(privateKey, this.config.encryptionKey),
        origin,
      });
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException(`An SSH key named "${name}" already exists`);
      throw err;
    }
  }

  /** The decrypted private key, for opening connections only. */
  async privateKey(id: string | Types.ObjectId): Promise<string> {
    const doc = await this.model.findById(id).select('name privateKeyEncrypted').lean().exec();
    if (!doc) throw new NotFoundException('SSH key not found');
    return decryptSecret(doc.privateKeyEncrypted, this.config.encryptionKey, `the SSH key "${doc.name}"`);
  }

  /** Servers, and Projects whose app clones with a key. */
  async usage(id: string): Promise<SshKeyUsage> {
    const oid = new Types.ObjectId(id);
    const [servers, projects] = await Promise.all([
      this.connection.collection('servers').find({ sshKeyId: oid }, { projection: { name: 1 } }).toArray(),
      this.connection
        .collection('projects')
        .find({ $or: [{ 'app.repo.sshKeyId': oid }, { 'app.extraRepos.sshKeyId': oid }] }, { projection: { name: 1 } })
        .toArray(),
    ]);
    return {
      servers: servers.map((s) => ({ id: s._id.toString(), name: s.name as string })),
      projects: projects.map((p) => ({ id: p._id.toString(), name: p.name as string })),
    };
  }

  async delete(id: string) {
    await this.getById(id);
    const used = await this.usage(id);
    if (used.servers.length || used.projects.length) {
      const names = [...used.servers, ...used.projects].map((u) => u.name).join(', ');
      throw new ConflictException(`The key is still used by ${names}`);
    }
    await this.model.deleteOne({ _id: id }).exec();
  }

  private validName(name: string): string {
    const label = (name || '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(label)) {
      throw new BadRequestException('Name: up to 64 letters, numbers, spaces, dots, dashes or underscores');
    }
    return label;
  }
}
