import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsString, MaxLength } from 'class-validator';
import { IsOptional } from '@/common/decorators/Validators';
import { FEEDBACK_KINDS, FEEDBACK_LIMITS } from '../Feedback.constants';

export class CreateFeedbackDto {
  @ApiProperty({ enum: FEEDBACK_KINDS })
  @IsIn([...FEEDBACK_KINDS])
  kind: (typeof FEEDBACK_KINDS)[number];

  @ApiProperty({ description: 'What went wrong, or the idea.' })
  @IsString()
  @MaxLength(FEEDBACK_LIMITS.messageMax * 2)
  message: string;

  @ApiPropertyOptional({
    description: 'The page route. Query, hash and record ids are removed.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  page?: string;

  @ApiPropertyOptional({ description: 'The web app version.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  appVersion?: string;
}
