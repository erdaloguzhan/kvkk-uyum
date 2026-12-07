'use client';

import { useState } from 'react';
import { ExportButton } from '@/components/export-button';
import { Badge, Empty, ErrorAlert, Loading, PageHeader, Stat } from '@/components/ui';
import { formatDate } from '@/lib/labels';
import type { ExportColumn } from '@/lib/export';
import type { TrainingReport, TrainingReportRow } from '@/lib/types';
import { useApi } from '@/lib/use-api';
import { useSession } from '@/lib/session';

const DETAIL: Record<TrainingReportRow['detail'], string> = {
  completed: 'Son testi başarıyla geçti',
  not_assigned: 'Bu yıl eğitim atanmadı',
  not_sent: 'Eğitim henüz gönderilmedi',
  not_started: 'Eğitime başlamadı',
  in_progress: 'Eğitime devam ediyor',
  failed: 'Son test geçme notunun altında',
};

/** Eğitim atanmamış çalışanın durumu boş görünür (Erdal 07.12.2026). */
const statusText = (r: TrainingReportRow) => (r.status === 'completed' ? 'Tamamladı' : r.status === 'not_completed' ? 'Tamamlamadı' : '');

const EXPORT_COLUMNS: ExportColumn<TrainingReportRow>[] = [
  { label: 'Adı Soyadı', value: (r) => r.fullName },
  { label: 'Eğitim', value: (r) => r.trainingName ?? '' },
  { label: 'Eğitim grubu', value: (r) => r.groupName ?? '' },
  { label: 'Gönderim tarihi', value: (r) => formatDate(r.sentAt) },
  { label: 'Tamamlama tarihi', value: (r) => formatDate(r.completedAt) },
  { label: 'Ön test', value: (r) => r.preTestScore },
  { label: 'Eğitim notu', value: (r) => r.postTestScore },
  { label: 'Durum', value: statusText },
  { label: 'Açıklama', value: (r) => (r.status ? DETAIL[r.detail] : '') },
  { label: 'İşten çıkış tarihi', value: (r) => formatDate(r.terminationDate) },
];

type StatusFilter = '' | 'completed' | 'not_completed' | 'not_assigned';

/**
 * Farkındalık Eğitimleri (Erdal 07.12.2026): çalışanların eğitim sonuçları yıllara göre; her çalışan
 * Tamamladı / Tamamlamadı olarak görünür. Sorumlu ve Yönetici yalnızca görüntüler.
 */
export default function AwarenessTrainingsPage() {
  const { org } = useSession();
  const [year, setYear] = useState<number | undefined>(undefined);
  const [status, setStatus] = useState<StatusFilter>('');
  const report = useApi<TrainingReport>('employees/training-report', year ? { year } : undefined);
  const data = report.data;
  const rows = (data?.items ?? []).filter((r) => !status || (status === 'not_assigned' ? r.status === null : r.status === status));
  const s = data?.summary;

  return (
    <>
      <PageHeader
        title="Farkındalık Eğitimleri"
        description={
          <>
            Çalışanlarınızın KVKK farkındalık eğitimleri yıllara göre. Eğitimin yılı, eğitimin çalışana gönderildiği tarihtir.
            Son testi geçme notuyla bitiren çalışan &ldquo;Tamamladı&rdquo;, eğitimi atanıp bitirmeyen çalışan
            &ldquo;Tamamlamadı&rdquo; olarak görünür; o yıl eğitim atanmamış çalışanın durumu boştur. Eğitimler Bi Artı
            tarafından gönderilir.
          </>
        }
        actions={
          <ExportButton
            fileName={`${org?.name ?? 'Kuruluş'} - Farkındalık Eğitimleri ${data?.year ?? ''}`.trim()}
            rows={rows}
            columns={EXPORT_COLUMNS}
          />
        }
      />
      <div className="toolbar">
        <select value={data?.year ?? ''} onChange={(e) => setYear(Number(e.target.value))} aria-label="Yıl">
          {(data?.years ?? []).map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)} aria-label="Durum">
          <option value="">Tüm çalışanlar</option>
          <option value="completed">Tamamlayanlar</option>
          <option value="not_completed">Tamamlamayanlar</option>
          <option value="not_assigned">Eğitim atanmayanlar</option>
        </select>
      </div>
      <ErrorAlert error={report.error} />
      {s && (
        <div className="grid grid-4" style={{ marginBottom: 16 }}>
          <Stat label="Tamamladı" value={s.completedEmployees} />
          <Stat label="Tamamlamadı" value={s.notCompletedEmployees} tone={s.notCompletedEmployees > 0 ? 'warn' : undefined} />
          <Stat label="Eğitim atanmadı" value={s.notAssignedEmployees} />
          <Stat
            label="Tamamlama oranı (eğitim atananlarda)"
            value={
              s.completedEmployees + s.notCompletedEmployees
                ? `%${Math.round((s.completedEmployees / (s.completedEmployees + s.notCompletedEmployees)) * 100)}`
                : '—'
            }
          />
        </div>
      )}
      <div className="card" style={{ padding: 0 }}>
        {report.loading && !data ? (
          <Loading />
        ) : rows.length === 0 ? (
          <Empty title="Kayıt yok">Bu yıl için çalışan veya eğitim kaydı bulunmuyor.</Empty>
        ) : (
          <div className="table-wrap" style={{ border: 0 }}>
            <table>
              <thead>
                <tr>
                  <th>Adı Soyadı</th>
                  <th>Eğitim</th>
                  <th>Gönderim tarihi</th>
                  <th>Tamamlama tarihi</th>
                  <th>Ön test</th>
                  <th>Eğitim notu</th>
                  <th>Durum</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.participantId ?? `e-${r.employeeId}`}>
                    <td>
                      {r.fullName}
                      {r.terminationDate && <div className="muted small">İşten çıkış: {formatDate(r.terminationDate)}</div>}
                    </td>
                    <td>
                      {r.trainingName ?? '—'}
                      {r.groupName && <div className="muted small">{r.groupName}</div>}
                    </td>
                    <td>{formatDate(r.sentAt)}</td>
                    <td>{formatDate(r.completedAt)}</td>
                    <td>{r.preTestScore ?? '—'}</td>
                    <td>{r.postTestScore ?? '—'}</td>
                    <td>
                      {r.status && (
                        <>
                          <Badge kind={r.status === 'completed' ? 'success' : 'warning'}>{statusText(r)}</Badge>
                          <div className="muted small">{DETAIL[r.detail]}</div>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
