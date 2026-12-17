import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class EmailAttachmentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  filename!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  contentType?: string;

  /** base64; size is checked after decoding against EMAIL_MAX_ATTACHMENT_BYTES. */
  @IsString()
  @IsNotEmpty()
  content!: string;
}
