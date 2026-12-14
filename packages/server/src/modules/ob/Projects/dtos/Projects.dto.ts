import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsOptional, ToNumber } from '@/common/decorators/Validators';
import { PROJECT_STATUSES, ProjectStatus } from '../projects.utils';

export class ProjectDto {
  @IsString()
  @MaxLength(255)
  @ApiProperty({ description: 'Project name' })
  name: string;

  @ToNumber()
  @IsInt()
  @ApiProperty({ description: 'Customer id' })
  customerId: number;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({ example: '2026-03-01' })
  startDate?: string | null;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({ example: '2026-06-30', description: 'End date' })
  endDate?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  @ApiPropertyOptional({ description: 'Notes' })
  description?: string | null;

  @IsOptional()
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @ApiPropertyOptional()
  costEstimate?: number | null;
}

export class ProjectStatusDto {
  @IsIn(PROJECT_STATUSES)
  @ApiProperty({ enum: PROJECT_STATUSES })
  status: ProjectStatus;
}

export class ProjectsQueryDto {
  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  customerId?: number;

  @IsOptional()
  @IsIn([...PROJECT_STATUSES, 'all'])
  @ApiPropertyOptional({ enum: [...PROJECT_STATUSES, 'all'] })
  status?: ProjectStatus | 'all';

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  search?: string;
}

export class PeriodQueryDto {
  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({ example: '2026-01-01' })
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional({ example: '2026-12-31' })
  toDate?: string;

  @IsOptional()
  @IsIn(['accrual', 'cash'])
  @ApiPropertyOptional({ enum: ['accrual', 'cash'] })
  basis?: 'accrual' | 'cash';
}

export class ProfitabilityQueryDto extends PeriodQueryDto {
  @IsOptional()
  @IsIn([...PROJECT_STATUSES, 'all'])
  @ApiPropertyOptional({ enum: [...PROJECT_STATUSES, 'all'] })
  status?: ProjectStatus | 'all';
}

export class TimeReportQueryDto {
  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  @ApiPropertyOptional()
  toDate?: string;

  @IsOptional()
  @IsIn(['worker', 'customer'])
  @ApiPropertyOptional({ enum: ['worker', 'customer'] })
  groupBy?: 'worker' | 'customer';

  @IsOptional()
  @ToNumber()
  @IsInt()
  @ApiPropertyOptional()
  projectId?: number;
}

export class EmployeeDto {
  @IsString()
  @MaxLength(100)
  @ApiProperty()
  displayName: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  firstName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @ApiPropertyOptional()
  lastName?: string | null;

  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  @ApiPropertyOptional()
  email?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  @ApiPropertyOptional()
  phone?: string | null;

  @IsOptional()
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @ApiPropertyOptional({ description: 'Default bill rate per hour' })
  defaultBillRate?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  @ApiPropertyOptional()
  notes?: string | null;
}

export class EmployeesQueryDto {
  @IsOptional()
  @IsIn(['active', 'inactive', 'all'])
  @ApiPropertyOptional({ enum: ['active', 'inactive', 'all'] })
  status?: 'active' | 'inactive' | 'all';
}

export class CostRateRowDto {
  @ToNumber()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(9999999999)
  @ApiProperty({ example: 30 })
  costRate: number;

  @IsDateString()
  @ApiProperty({ example: '2026-01-01' })
  effectiveFrom: string;
}

export class CostRatesDto {
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CostRateRowDto)
  @ApiProperty({ type: [CostRateRowDto] })
  rates: CostRateRowDto[];
}

export class ProjectSettingsDto {
  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional()
  projectsEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional()
  timeBillableByDefault?: boolean;

  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(0)
  @Max(6)
  @ApiPropertyOptional({ description: 'First day of the week, 0 = Sunday' })
  weekStart?: number;
}
