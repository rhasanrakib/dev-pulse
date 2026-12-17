import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { RedisService } from '../redis/redis.service';
import type { TerminalTicket } from './interfaces/terminal.interface';

const TICKET_TTL_SECONDS = 60;

/**
 * One-time tickets for opening a terminal WebSocket. The page asks for one
 * with its CSRF token; the socket must present it within a minute, from the
 * same signed-in session. A ticket works once.
 */
@Injectable()
export class TerminalTicketsService {
  constructor(private readonly redis: RedisService) {}

  private key(ticket: string) {
    return `devrelay:term-ticket:${ticket}`;
  }

  async issue(data: TerminalTicket): Promise<string> {
    const ticket = randomBytes(24).toString('base64url');
    await this.redis.getClient().set(this.key(ticket), JSON.stringify(data), 'EX', TICKET_TTL_SECONDS);
    return ticket;
  }

  /** Returns the ticket's data and deletes it, or null if unknown, used or expired. */
  async consume(ticket: string): Promise<TerminalTicket | null> {
    if (!/^[A-Za-z0-9_-]{32}$/.test(ticket)) return null;
    const res = await this.redis.getClient().multi().get(this.key(ticket)).del(this.key(ticket)).exec();
    const raw = res?.[0]?.[1];
    return typeof raw === 'string' ? (JSON.parse(raw) as TerminalTicket) : null;
  }
}
