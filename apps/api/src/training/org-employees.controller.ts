import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { PERMISSIONS } from '@kvkk/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuthUser, CurrentOrg, CurrentUser, OrgContext, RequirePermissions } from '../common/request-context';
import { ZodPipe } from '../common/zod.pipe';
import { employeesTemplateXlsx } from './employees-import';
import { EmployeesService } from './employees.service';
import { sendFile, XLSX_MIME } from './files';
import { TrainingReportService } from './training-report.service';
import { employeeBody } from './training.schema';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const reportQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() });
const importQuery = z.object({ dryRun: z.enum(['true', 'false']).default('false') });

/**
 * Kuruluşun kendi çalışanları (Sorumlu panelindeki "Çalışanlar" menüsü, Erdal 06.12.2026). Kurallar yönetim
 * panelindekiyle aynıdır (EmployeesService); yalnızca oturumdaki kuruluşun çalışanlarına erişilir.
 * Sorumlu ekler/düzenler/siler/içe aktarır, Yönetici yalnızca görür. Eğitim Portalı erişimi göndermek ve
 * eğitim grupları yönetim panelinde (Bi Artı) kalır.
 */
@Controller('employees')
export class OrgEmployeesController {
  constructor(
    private readonly employees: EmployeesService,
    private readonly trainingReport: TrainingReportService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.EMPLOYEES_READ)
  async list(@CurrentOrg() org: OrgContext) {
    return { items: await this.employees.list(org.id) };
  }

  /** "Farkındalık Eğitimleri" raporu: yıla göre çalışanların eğitimleri, Tamamladı / Tamamlamadı (Erdal 07.12.2026). */
  @Get('training-report')
  @RequirePermissions(PERMISSIONS.EMPLOYEES_READ)
  report(@CurrentOrg() org: OrgContext, @Query(new ZodPipe(reportQuery)) query: z.infer<typeof reportQuery>) {
    return this.trainingReport.report(org.id, query.year);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.EMPLOYEES_MANAGE)
  create(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(employeeBody)) body: z.infer<typeof employeeBody>,
  ) {
    return this.employees.create(user.id, org.id, body);
  }

  /** Boş Excel içe aktarma şablonu. */
  @Get('import-template')
  @RequirePermissions(PERMISSIONS.EMPLOYEES_MANAGE)
  async template(@Res() res: Response) {
    sendFile(res, await employeesTemplateXlsx(), 'Çalışan listesi şablonu.xlsx', XLSX_MIME);
  }

  /** Excel'den içe aktarma (`file` alanında .xlsx). `?dryRun=true` yalnızca denetler. */
  @Post('import')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.EMPLOYEES_MANAGE)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  import(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Query(new ZodPipe(importQuery)) query: z.infer<typeof importQuery>,
  ) {
    if (!file) throw new BadRequestException('Dosya gerekli');
    return this.employees.import(user.id, org.id, file.buffer, query.dryRun === 'true');
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.EMPLOYEES_MANAGE)
  update(
    @CurrentOrg() org: OrgContext,
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(employeeBody.partial())) body: Partial<z.infer<typeof employeeBody>>,
  ) {
    return this.employees.update(user.id, org.id, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.EMPLOYEES_MANAGE)
  async remove(@CurrentOrg() org: OrgContext, @CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.employees.remove(user.id, org.id, id);
  }
}
