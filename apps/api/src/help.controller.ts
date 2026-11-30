import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';

/**
 * Kullanım Kılavuzu PDF'i. Sistemin çalışma şeklini anlattığı için herkese açık değildir (Erdal, 2026-11-30):
 * yalnızca oturum açmış panel kullanıcıları (genel AuthGuard, `access` belirteci) indirebilir; çalışan portalı
 * belirteçleri kabul edilmez. Dosya: apps/api/assets/kullanim-kilavuzu.pdf (yenileme: tools/kilavuz-pdf/README.md).
 */
const USER_GUIDE = path.join(__dirname, '../assets/kullanim-kilavuzu.pdf');
const FILE_NAME = 'KVK Uyum Kullanım Kılavuzu.pdf';

@Controller('help')
export class HelpController {
  @Get('user-guide')
  async userGuide(@Res() res: Response) {
    const content = await readFile(USER_GUIDE);
    const asciiName = FILE_NAME.normalize('NFKD').replace(/[^\x20-\x7e]/g, '');
    res
      .type('application/pdf')
      .set('Cache-Control', 'private, no-store')
      .set('Content-Disposition', `inline; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(FILE_NAME)}`)
      .send(content);
  }
}
