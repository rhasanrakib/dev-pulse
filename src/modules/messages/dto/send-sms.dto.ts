import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { INTEGRATION_KEY_REGEX } from '../../../common/methods/integration-channel';
import { E164_REGEX, normalizePhone } from '../../../common/methods/address-list';
import { MAX_SMS_LENGTH, MAX_SMS_RECIPIENTS } from '../messages.constants';

export class SendSmsDto {
  /** Integration key; omitted means the Project's default SMS Integration. */
  @IsOptional()
  @IsString()
  @Matches(INTEGRATION_KEY_REGEX, { message: 'integration must be an Integration key such as school-a-sms' })
  integration?: string;

  /** E.164 numbers; spaces, dashes and brackets are removed first. */
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((v) => (typeof v === 'string' ? normalizePhone(v) : v))
      : value,
  )
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SMS_RECIPIENTS)
  @Matches(E164_REGEX, { each: true, message: 'to must contain E.164 phone numbers such as +8801711000000' })
  to!: string[];

  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_SMS_LENGTH)
  message!: string;
}
