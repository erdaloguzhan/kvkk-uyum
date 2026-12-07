import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { Database, InjectDb } from '../db/db.module';
import { employees } from '../db/schema';
import { GroupsService } from './groups.service';

const byTurkish = (a: string, b: string) => a.localeCompare(b, 'tr');
/** Türkiye saati (UTC+3, yaz saati uygulaması yok). */
const TR_OFFSET_MS = 3 * 60 * 60 * 1000;
const yearOf = (d: Date) => new Date(d.getTime() + TR_OFFSET_MS).getUTCFullYear();

/** null: çalışana o yıl eğitim atanmadı; durum boş gösterilir (Erdal 07.12.2026). */
export type ReportStatus = 'completed' | 'not_completed' | null;
/** Tamamlamadı durumunun ayrıntısı. */
export type ReportDetail = 'completed' | 'not_assigned' | 'not_sent' | 'not_started' | 'in_progress' | 'failed';

export interface TrainingReportRow {
  /** Katılım kaydı; eğitime atanmamış çalışan satırında null. */
  participantId: string | null;
  employeeId: string;
  fullName: string;
  terminationDate: string | null;
  trainingName: string | null;
  groupName: string | null;
  sentAt: Date | null;
  completedAt: Date | null;
  preTestScore: number | null;
  postTestScore: number | null;
  status: ReportStatus;
  detail: ReportDetail;
}

/**
 * Kuruluş panelindeki "Farkındalık Eğitimleri" raporu (Erdal 07.12.2026): seçilen yılda çalışanların
 * eğitimleri ve her birinin Tamamladı / Tamamlamadı durumu.
 *
 * Bir eğitimin yılı, çalışana gönderildiği tarihtir; henüz gönderilmediyse grubun başlatıldığı, o da yoksa
 * grubun oluşturulduğu tarih. O yıl çalışmış (işe giriş yıl sonundan önce, çıkış yıl başından sonra) ama
 * hiçbir eğitime atanmamış çalışanlar da listelenir; durumları boştur (Erdal 07.12.2026: atama yapılmadıysa
 * boş görünsün, atanıp bitirilmediyse "Tamamlamadı").
 */
@Injectable()
export class TrainingReportService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly groups: GroupsService,
  ) {}

  async report(orgId: string, requestedYear?: number) {
    const results = await this.groups.results({ organizationId: orgId });
    const withYear = results.map((r) => ({ ...r, year: yearOf(r.sentAt ?? r.groupAssignedAt ?? r.groupCreatedAt) }));
    const currentYear = yearOf(new Date());
    const years = [...new Set([currentYear, ...withYear.map((r) => r.year)])].sort((a, b) => b - a);
    const year = requestedYear ?? currentYear;

    const items: TrainingReportRow[] = withYear
      .filter((r) => r.year === year)
      .map((r) => {
        const detail: ReportDetail = r.completedAt
          ? 'completed'
          : !r.sentAt
            ? 'not_sent'
            : r.passed === false
              ? 'failed'
              : r.startedAt
                ? 'in_progress'
                : 'not_started';
        return {
          participantId: r.id,
          employeeId: r.employeeId,
          fullName: r.fullName,
          terminationDate: null,
          trainingName: r.trainingName,
          groupName: r.groupName,
          sentAt: r.sentAt,
          completedAt: r.completedAt,
          preTestScore: r.preTestScore,
          postTestScore: r.postTestScore,
          status: r.completedAt ? 'completed' : 'not_completed',
          detail,
        };
      });

    const staff = await this.db
      .select({
        id: employees.id,
        firstName: employees.firstName,
        lastName: employees.lastName,
        hireDate: employees.hireDate,
        terminationDate: employees.terminationDate,
      })
      .from(employees)
      .where(eq(employees.organizationId, orgId));
    const termination = new Map(staff.map((e) => [e.id, e.terminationDate]));
    for (const row of items) row.terminationDate = termination.get(row.employeeId) ?? null;

    const assigned = new Set(items.map((r) => r.employeeId));
    const start = `${year}-01-01`;
    const end = `${year}-12-31`;
    for (const e of staff) {
      if (assigned.has(e.id)) continue;
      if (e.hireDate && e.hireDate > end) continue;
      if (e.terminationDate && e.terminationDate < start) continue;
      items.push({
        participantId: null,
        employeeId: e.id,
        fullName: `${e.firstName} ${e.lastName}`,
        terminationDate: e.terminationDate,
        trainingName: null,
        groupName: null,
        sentAt: null,
        completedAt: null,
        preTestScore: null,
        postTestScore: null,
        status: null,
        detail: 'not_assigned',
      });
    }
    items.sort((a, b) => byTurkish(a.fullName, b.fullName) || byTurkish(a.trainingName ?? '', b.trainingName ?? ''));

    // Özet çalışan başına: o yıl en az bir eğitimi tamamlayan "tamamladı", eğitimi olup hiçbirini bitirmeyen
    // "tamamlamadı", hiç eğitimi atanmayan "atanmadı" sayılır.
    const people = new Map<string, ReportStatus>();
    for (const r of items) {
      const prev = people.get(r.employeeId);
      people.set(r.employeeId, prev === 'completed' || r.status === 'completed' ? 'completed' : (prev ?? r.status));
    }
    const statuses = [...people.values()];
    const completedEmployees = statuses.filter((v) => v === 'completed').length;
    const notCompletedEmployees = statuses.filter((v) => v === 'not_completed').length;
    return {
      year,
      years,
      summary: {
        employees: people.size,
        completedEmployees,
        notCompletedEmployees,
        notAssignedEmployees: people.size - completedEmployees - notCompletedEmployees,
      },
      items,
    };
  }
}
