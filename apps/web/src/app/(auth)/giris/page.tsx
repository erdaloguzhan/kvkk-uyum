'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { FormEvent, Suspense, useEffect, useRef, useState } from 'react';
import { AuthCard } from '@/components/auth-card';
import { ErrorAlert, Field } from '@/components/ui';
import { api, ApiError, errorText } from '@/lib/api';
import { solveCaptcha } from '@/lib/captcha';
import { ActiveRole, roleTarget, selectableRoles, useSession } from '@/lib/session';
import type { Me } from '@/lib/types';

function safeNext(value: string | null): string {
  // Yalnızca site içi adreslere yönlendirilir.
  return value && value.startsWith('/') && !value.startsWith('//') ? value : '/';
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const { me, role, reload, chooseRole } = useSession();
  // Kod doğrulanırken yönlendirmeyi submitCode yapar; aşağıdaki etki yalnızca zaten açık oturum içindir.
  const verifying = useRef(false);
  const [email, setEmail] = useState(params.get('eposta') ?? '');
  const [password, setPassword] = useState('');
  const [challengeId, setChallengeId] = useState<string | null>(null);
  /** Kodun gönderildiği yer: SMS ise maskeli cep telefonu, değilse e-posta. */
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [account, setAccount] = useState<{ fullName: string; roleLabel: string | null } | null>(null);
  const [code, setCode] = useState('');
  /** DEMO hesabı: ziyaretçiden doğrulama kodunun gideceği kendi cep telefonu istenir. */
  const [needPhone, setNeedPhone] = useState(false);
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const next = safeNext(params.get('sonra'));

  useEffect(() => {
    if (me && !verifying.current) router.replace(role ? roleTarget(role, next) : next);
  }, [me, role, next, router]);

  /**
   * Birden çok rolü olan kişi rol seçim ekranına gider. Platform yöneticisi rolü seçimde yoktur:
   * /admin adresinden gelen platform yöneticisi doğrudan o rolle girer.
   */
  function enter(user: Me) {
    if (next.startsWith('/admin') && user.isPlatformAdmin) {
      chooseRole({ kind: 'admin' });
      return router.replace(next);
    }
    const roles = selectableRoles(user);
    if (roles.length > 1) return router.replace(`/rol-sec?sonra=${encodeURIComponent(next)}`);
    const only: ActiveRole | null = roles[0]?.role ?? (user.isPlatformAdmin ? { kind: 'admin' } : null);
    if (only) chooseRole(only);
    router.replace(only ? roleTarget(only, next) : next);
  }

  async function submitPassword(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<
        | { phoneRequired: true }
        | {
            phoneRequired?: undefined;
            challengeId: string;
            channel: 'sms' | 'email';
            destination: string | null;
            fullName: string;
            roleLabel: string | null;
          }
      >('auth/login', {
        method: 'POST',
        body: { email, password, captchaToken: await solveCaptcha(), ...(needPhone ? { phone } : {}) },
        auth: false,
      });
      if (res.phoneRequired) {
        setNeedPhone(true);
        return;
      }
      setChallengeId(res.challengeId);
      setAccount({ fullName: res.fullName, roleLabel: res.roleLabel });
      setSentTo(res.channel === 'sms' && res.destination ? `${res.destination} numaralı cep telefonunuza SMS ile` : `${email} adresine`);
      setCode('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    verifying.current = true;
    try {
      const res = await fetch('/api/session/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ challengeId, code }),
      });
      if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
      const user = await reload();
      if (user) enter(user);
      else router.replace(next);
    } catch (err) {
      verifying.current = false;
      setError(errorText(err));
      setBusy(false);
    }
  }

  if (challengeId) {
    return (
      <AuthCard
        legal="panel"
        title="Doğrulama kodu"
        below={<PurchaseNote />}
        greeting={
          account && {
            fullName: account.fullName,
            text: `KVK Uyum Yönetim Sistemi ${account.roleLabel ? `${account.roleLabel} ` : ''}hesabınıza giriş için doğrulama kodunu girin.`,
          }
        }
        subtitle={<>{sentTo} 6 haneli bir kod gönderdik. Kod 10 dakika geçerlidir.{sentTo?.endsWith('adresine') && ' Gelen kutunuzda göremezseniz Gereksiz/Spam klasörüne de bakın.'}</>}
      >
        <form className="form" onSubmit={submitCode}>
          <ErrorAlert error={error} />
          <Field label="Kod" htmlFor="code">
            <input
              id="code"
              className="code-input"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              pattern="\d{6}"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              autoFocus
              required
            />
          </Field>
          <button className="btn btn-primary" disabled={busy || code.length !== 6}>
            {busy ? 'Kontrol ediliyor…' : 'Giriş yap'}
          </button>
        </form>
        <div className="auth-links">
          <button type="button" className="btn-link" onClick={() => setChallengeId(null)}>
            ← Geri dön
          </button>
          <button type="button" className="btn-link" onClick={() => submitPassword()} disabled={busy}>
            Kodu yeniden gönder
          </button>
        </div>
      </AuthCard>
    );
  }

  if (needPhone) {
    return (
      <AuthCard legal="panel" title="Demo girişi" below={<PurchaseNote />} subtitle="Doğrulama kodunu almak için cep telefonu numaranızı yazın.">
        <form className="form" onSubmit={submitPassword}>
          <ErrorAlert error={error} />
          <Field label="Cep telefonu" htmlFor="phone">
            <input
              id="phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="05XX XXX XX XX"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              required
              autoFocus
            />
          </Field>
          <p className="small muted">
            Numaranız yalnızca doğrulama kodunu göndermek ve demo kullanımıyla ilgili sizinle iletişime geçmek için kullanılır. Ayrıntılar{' '}
            <a href="/hukuki/kullanici-aydinlatma-metni" target="_blank" rel="noopener">
              Kullanıcı Aydınlatma Metni
            </a>
            &apos;nde.
          </p>
          <button className="btn btn-primary" disabled={busy}>
            {busy ? 'Gönderiliyor…' : 'Kodu gönder'}
          </button>
        </form>
        <div className="auth-links">
          <button type="button" className="btn-link" onClick={() => setNeedPhone(false)}>
            ← Geri dön
          </button>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard legal="panel" title="Giriş" below={<PurchaseNote />}>
      <form className="form" onSubmit={submitPassword}>
        <ErrorAlert error={error} />
        <Field label="E-posta" htmlFor="email">
          <input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </Field>
        <Field label="Şifre" htmlFor="password">
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </Field>
        <button className="btn btn-primary" disabled={busy}>
          {busy ? 'Kontrol ediliyor…' : 'Devam'}
        </button>
      </form>
      <div className="auth-links">
        <Link href="/sifremi-unuttum">Şifremi unuttum</Link>
      </div>
      <p className="small muted" style={{ marginTop: 14 }}>
        Hesabınız kuruluşunuz sisteme eklendiğinde açılır ve e-posta adresinize şifre oluşturma bağlantısı gönderilir.
      </p>
    </AuthCard>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}

const PURCHASE_URL = 'https://www.biartidanismanlik.com/product-page/kvkk-uyum-y%C3%B6netim-sistemi';

function PurchaseNote() {
  return (
    <>
      Henüz uygulamaya sahip değilseniz,{' '}
      <a href={PURCHASE_URL} target="_blank" rel="noopener noreferrer">
        &quot;{decodeURI(PURCHASE_URL)}&quot;
      </a>{' '}
      adresinde ürün detaylarını inceleyebilir ve kredi kartı ile satın alabilirsiniz.
    </>
  );
}
