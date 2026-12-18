import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { INTEGRATION_KEY_REGEX } from '../../../common/constants/integration-channel.constants';
import { MAX_ATTACHMENTS } from '../../../common/constants/attachment-policy.constants';
import { MAX_EMAIL_BODY_LENGTH, MAX_EMAIL_RECIPIENTS, MAX_SUBJECT_LENGTH } from '../../../common/constants/messages.constants';
import { EmailAttachmentDto } from './email-attachment.dto';

export class SendEmailDto {
  /** Integration key; omitted means the Project's default Email Integration. */
  @IsOptional()
  @IsString()
  @Matches(INTEGRATION_KEY_REGEX, { message: 'integration must be an Integration key such as school-a-smtp' })
  integration?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_EMAIL_RECIPIENTS)
  @IsEmail({}, { each: true, message: 'to must contain only valid email addresses' })
  to!: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_EMAIL_RECIPIENTS)
  @IsEmail({}, { each: true, message: 'cc must contain only valid email addresses' })
  cc?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_EMAIL_RECIPIENTS)
  @IsEmail({}, { each: true, message: 'bcc must contain only valid email addresses' })
  bcc?: string[];

  @IsOptional()
  @IsEmail({}, { message: 'replyTo must be a valid email address' })
  replyTo?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_SUBJECT_LENGTH)
  @Matches(/^[^\r\n]*$/, { message: 'subject must be a single line' })
  subject!: string;

  @ValidateIf((o: SendEmailDto) => o.html === undefined || o.text !== undefined)
  @IsString({ message: 'text or html is required' })
  @IsNotEmpty({ message: 'text or html is required' })
  @MaxLength(MAX_EMAIL_BODY_LENGTH)
  text?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_EMAIL_BODY_LENGTH)
  html?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ATTACHMENTS)
  @ValidateNested({ each: true })
  @Type(() => EmailAttachmentDto)
  attachments?: EmailAttachmentDto[];
}
