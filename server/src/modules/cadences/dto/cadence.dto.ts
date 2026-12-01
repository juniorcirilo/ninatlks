import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from 'class-validator';

const TRIGGER_EVENTS = [
  'stage_change',
  'manual',
  'no_show',
  'meeting_attended',
];
const CHANNELS = ['voice', 'whatsapp', 'email'];

/** Uma variante de mensagem pra teste A/B de step de WhatsApp — ver
 * cadence-tick.processor.ts (sorteio ponderado) e
 * cadence_step_variant_log (métrica de envio por variante). */
export class CadenceStepVariantDto {
  @IsString()
  key!: string;

  @IsString()
  message!: string;

  @IsOptional()
  @IsNumber()
  weight?: number;
}

export class CadenceStepDto {
  @IsNumber()
  offset_hours!: number;

  @IsIn(CHANNELS)
  channel!: string;

  @IsOptional()
  @IsString()
  template_key?: string | null;

  @IsOptional()
  @IsString()
  message?: string | null;

  /** Quando presente (2+ itens), o step sorteia uma variante por peso em vez
   * de usar `message` — só vale para channel='whatsapp'. */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CadenceStepVariantDto)
  variants?: CadenceStepVariantDto[];
}

export class UpsertCadenceDto {
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsString()
  name!: string;

  @IsOptional()
  @IsString()
  description?: string | null;

  @IsIn(TRIGGER_EVENTS)
  trigger_event!: string;

  @IsOptional()
  @IsUUID()
  trigger_stage_id?: string | null;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CadenceStepDto)
  steps!: CadenceStepDto[];

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class EnrollContactDto {
  @IsUUID()
  contactId!: string;
}
