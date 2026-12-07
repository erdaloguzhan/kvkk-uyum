import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Database, DB } from '../src/db/db.module';
import { employees, trainingGroups, trainingParticipants, trainings } from '../src/db/schema';
import { addMember, createApp, createOrg, registerAndLogin } from './helpers';

/** Kuruluş panelindeki "Farkındalık Eğitimleri" raporu (Erdal 07.12.2026). */
describe('Farkındalık Eğitimleri raporu', () => {
  let app: INestApplication;
  let server: any;
  let db: Database;

  beforeAll(async () => {
    app = await createApp();
    server = app.getHttpServer();
    db = app.get(DB);
  });
  afterAll(() => app.close());

  it('yıla göre çalışanları Tamamladı / Tamamlamadı olarak listeler; Yönetici görür', async () => {
    const owner = await registerAndLogin(app);
    const orgId = await createOrg(app, owner, { name: 'Rapor Test A.Ş.' });
    const other = await createOrg(app, owner, { name: 'Başka Kuruluş A.Ş.' });
    const approver = await addMember(app, orgId, 'approver');
    const as = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Organization-Id': orgId });

    const [ali, ayse, can, eski, yeni] = await db
      .insert(employees)
      .values([
        { organizationId: orgId, firstName: 'Ali', lastName: 'Yılmaz' },
        { organizationId: orgId, firstName: 'Ayşe', lastName: 'Kaya' },
        { organizationId: orgId, firstName: 'Can', lastName: 'Demir' },
        { organizationId: orgId, firstName: 'Eski', lastName: 'Çalışan', terminationDate: '2024-06-30' },
        { organizationId: orgId, firstName: 'Yeni', lastName: 'Çalışan', hireDate: '2026-03-01' },
      ])
      .returning();
    const [outsider] = await db.insert(employees).values({ organizationId: other, firstName: 'Dış', lastName: 'Kişi' }).returning();
    const [training] = await db.insert(trainings).values({ name: 'KVKK Farkındalık', status: 'active' }).returning();
    const [g2025, g2026, gOther] = await db
      .insert(trainingGroups)
      .values([
        { organizationId: orgId, trainingId: training.id, name: '2025 grubu', assignedAt: new Date('2025-02-01T09:00:00Z') },
        { organizationId: orgId, trainingId: training.id, name: '2026 grubu', assignedAt: new Date('2026-02-01T09:00:00Z') },
        { organizationId: other, trainingId: training.id, name: 'Dış grup', assignedAt: new Date('2026-02-01T09:00:00Z') },
      ])
      .returning();
    await db.insert(trainingParticipants).values([
      // 31.12.2025 22:30 UTC = Türkiye saatiyle 1 Ocak 2026: 2026 yılına sayılır.
      { groupId: g2025.id, employeeId: ali.id, sentAt: new Date('2025-12-31T22:30:00Z'), completedAt: new Date('2026-01-02T10:00:00Z') },
      { groupId: g2025.id, employeeId: eski.id, sentAt: new Date('2025-02-01T09:00:00Z'), completedAt: new Date('2025-02-02T09:00:00Z') },
      { groupId: g2026.id, employeeId: ayse.id, sentAt: new Date('2026-02-01T09:00:00Z') },
      { groupId: g2026.id, employeeId: yeni.id },
      { groupId: gOther.id, employeeId: outsider.id, sentAt: new Date('2026-02-01T09:00:00Z') },
    ]);

    const r2026 = await request(server).get('/api/v1/employees/training-report?year=2026').set(as(approver.accessToken)).expect(200);
    expect(r2026.body.years).toEqual(expect.arrayContaining([2026, 2025]));
    const byName = Object.fromEntries(r2026.body.items.map((r: any) => [r.fullName, r]));
    expect(Object.keys(byName).sort()).toEqual(['Ali Yılmaz', 'Ayşe Kaya', 'Can Demir', 'Yeni Çalışan'].sort());
    expect(byName['Ali Yılmaz']).toMatchObject({ status: 'completed', detail: 'completed', trainingName: 'KVKK Farkındalık' });
    expect(byName['Ayşe Kaya']).toMatchObject({ status: 'not_completed', detail: 'not_started' });
    expect(byName['Yeni Çalışan']).toMatchObject({ status: 'not_completed', detail: 'not_sent' });
    expect(byName['Can Demir']).toMatchObject({ status: null, detail: 'not_assigned', participantId: null });
    expect(r2026.body.summary).toEqual({ employees: 4, completedEmployees: 1, notCompletedEmployees: 2, notAssignedEmployees: 1 });

    const r2025 = await request(server).get('/api/v1/employees/training-report?year=2025').set(as(owner.accessToken)).expect(200);
    const names2025 = r2025.body.items.map((r: any) => `${r.fullName}:${r.detail}`).sort();
    // Yeni Çalışan 2026'da işe girdi, 2025 listesinde yok; Eski Çalışan 2025'te tamamladı.
    expect(names2025).toEqual(['Ali Yılmaz:not_assigned', 'Ayşe Kaya:not_assigned', 'Can Demir:not_assigned', 'Eski Çalışan:completed'].sort());

    await request(server).get('/api/v1/employees/training-report?year=abc').set(as(owner.accessToken)).expect(400);
  });
});
