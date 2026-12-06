'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { EmployeesManager } from '@/components/employees-manager';
import { OrgUsers } from '@/components/org-users';
import { Loading, PageHeader } from '@/components/ui';
import type { AdminOrganization } from '@/lib/types';
import { useApi } from '@/lib/use-api';

/** Kuruluş sayfası (yönetim paneli): sistem kullanıcıları ve çalışanlar. */
export default function AdminOrganizationPage() {
  const { id } = useParams<{ id: string }>();
  const orgs = useApi<{ items: AdminOrganization[] }>('admin/organizations');
  if (orgs.loading && !orgs.data) return <Loading />;
  const org = orgs.data?.items.find((o) => o.id === id);

  return (
    <>
      <PageHeader
        title={org?.name ?? 'Kuruluş'}
        description={
          <>
            <Link href="/admin">← Kuruluşlar</Link> · Sistem kullanıcıları ve çalışanlar. Çalışanlar yayınlanmış KVKK dokümanlarını Eğitim Portalında okur. Eğitim grupları bu listeden oluşturulur; eğitim
            gönderilecek çalışanın cep telefonu (portal kullanıcı adı) ve e-posta adresi olmalıdır. Kuruluşun KVKK Sorumlusu da
            çalışanlarını kendi panelindeki Çalışanlar menüsünden girebilir.
          </>
        }
      />
      <OrgUsers orgId={id} />
      <EmployeesManager
        base={`admin/organizations/${id}/employees`}
        exportName={`${org?.name ?? 'Kuruluş'} - Çalışanlar`}
        canManage
        canSendPortalAccess
      />
    </>
  );
}
