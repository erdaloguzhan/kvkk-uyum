'use client';

import { PERMISSIONS } from '@kvkk/shared';
import { EmployeesManager } from '@/components/employees-manager';
import { PageHeader } from '@/components/ui';
import { useSession } from '@/lib/session';

/** Kuruluşun çalışanları (Erdal 06.12.2026): Sorumlu ekler/düzenler/Excel'den aktarır, Yönetici yalnızca görür. */
export default function EmployeesPage() {
  const { can, org } = useSession();
  const canManage = can(PERMISSIONS.EMPLOYEES_MANAGE);
  return (
    <>
      <PageHeader
        title="Çalışanlar"
        description={
          <>
            Kuruluşunuzun çalışan listesi. Çalışanlar yayınlanmış KVKK dokümanlarını ve kendilerine gönderilen eğitimleri Eğitim
            Portalında görür; portala cep telefonu ve SMS koduyla girer, bu yüzden cep telefonu kişiye özel olmalıdır. Ayrılan
            çalışanın kaydını silmek yerine işten çıkış tarihini girin.
          </>
        }
      />
      <EmployeesManager base="employees" exportName={`${org?.name ?? 'Kuruluş'} - Çalışanlar`} canManage={canManage} />
    </>
  );
}
