import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class UpsertSalesRepDto {
  @IsString()
  @MinLength(2)
  nome!: string;

  /** Outras grafias do nome como o ERP envia (ex.: "JAIME J. SILVA"). */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  aliases?: string[];

  /** Aceita "(41) 99999-0000", "+5541999990000"…; normalizado para E.164. */
  @IsOptional()
  @IsString()
  phone?: string | null;

  @IsOptional()
  @IsEmail()
  email?: string | null;

  @IsOptional()
  @IsUUID()
  userId?: string | null;

  /** false = desligado/demitido. Omitido em edição = mantém. */
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  /** Para onde vão as transferências de um vendedor desligado. Omitido = mantém. */
  @IsOptional()
  @IsIn(['CENTRAL_COMERCIAL', 'VENDEDOR_SUBSTITUTO'])
  destinoRedirecionamento?: 'CENTRAL_COMERCIAL' | 'VENDEDOR_SUBSTITUTO';

  /** Obrigatório com destino VENDEDOR_SUBSTITUTO. */
  @IsOptional()
  @IsUUID()
  vendedorSubstitutoId?: string | null;

  /** Código do funcionário no ERP. null apaga; omitido mantém. */
  @IsOptional()
  @IsInt()
  @Min(1)
  erpFuncionarioId?: number | null;

  /** COMERCIAL (default) ou FINANCEIRO — cobrança só transborda para FINANCEIRO. */
  @IsOptional()
  @IsIn(['COMERCIAL', 'FINANCEIRO'])
  departamento?: 'COMERCIAL' | 'FINANCEIRO';

  /** Atendente padrão do departamento (um ativo por departamento). Exige telefone. */
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  /** Como a IA cita o destino (ex.: "nossa central de atendimento comercial"). */
  @IsOptional()
  @IsString()
  nomeFalado?: string | null;
}

export class ErpSalesRepDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  erp_funcionario_id!: number;

  @IsString()
  nome!: string;

  /** "ATIVO", "INATIVO", "DEMITIDO", "DESLIGADO", true/false, 1/0… */
  @IsDefined()
  status_erp!: unknown;
}

export class ImportErpSalesRepsDto {
  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => ErpSalesRepDto)
  items!: ErpSalesRepDto[];
}

export class BulkSalesRepsDto {
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => UpsertSalesRepDto)
  items!: UpsertSalesRepDto[];
}
